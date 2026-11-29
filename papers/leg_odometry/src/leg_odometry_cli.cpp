// Offline leg odometry on a proprioceptive CSV (IMU + joint positions +
// contact flags), e.g. the GrandTour CSVs of the IIT DLS state estimation
// benchmark.  Writes the IMU trajectory in TUM format.
//
//   leg_odometry_cli --method inekf|bloesch|is|muse --robot robot.cfg
//                    --sensor sensor_data.csv --out traj.tum [options]
#include <chrono>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <map>
#include <memory>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

#include "leg_odometry/bloesch_ekf.h"
#include "leg_odometry/contact_inekf.h"
#include "leg_odometry/invariant_smoother.h"
#include "leg_odometry/lie.h"
#include "leg_odometry/muse.h"
#include "leg_odometry/robot_model.h"

using namespace leg_odometry;

namespace {

void usage() {
  std::cerr
      << "usage: leg_odometry_cli --method inekf|bloesch|is|muse --robot <cfg> --sensor <csv> --out <tum>\n"
         "  --init gravity|identity   initial attitude (default gravity: roll/pitch from the mean\n"
         "                            accelerometer of the first --init-samples rows, yaw 0)\n"
         "  --init-samples N          (default 1)\n"
         "  --no-oc                   Bloesch: plain EKF linearisation (no Sec. IV-B constraint)\n"
         "  --oc-projection           Bloesch: enforce the constraint by Huang et al.'s projection\n"
         "                            (not in the paper)\n"
         "  --no-bias                 do not estimate IMU biases\n"
         "  Invariant smoother (--method is): --window N (default 3) --max-iterations N (10)\n"
         "  --max-backtracking N (3) --slip-rejection --contact-loop --foot-slip V\n"
         "  --is-foot-swing V (swing-foot density, not in the paper; default 1)\n"
         "  --is-min-interval S (merge measurements closer than S, not in the paper; 1e-3)\n"
         "  MUSE (--method muse, proprioceptive, no slip detection): --muse-config main|master\n"
         "  (values of the authors' public code, branch main = ANYmal defaults, master = Unitree;\n"
         "  default main) --muse-kp K --muse-ki K --muse-zero-stance-update (not in the paper)\n"
         "  --muse-no-pseudo-magnetometer (accelerometer-only attitude measurement)\n"
         "  Not in the papers, default off (IIT DLS benchmark IEKF choices, for ablation):\n"
         "  --no-imu-lever-arm        foot vectors from the base origin, IMU axes\n"
         "  --inekf-first-order       InEKF: Phi = I + A dt, Q_d = Adj Qc Adj^T dt\n"
         "  --inekf-kaist-terms       InEKF: 1/2 g^x dt in A(p,R), acc noise on position\n"
         "  --inekf-euler-mean        InEKF: Euler mean propagation instead of eq. 50\n"
         "  --inekf-stale-contact-rotation  InEKF: new contacts use the pre-correction rotation\n"
         "  --gyro V --acc V --gyro-bias V --acc-bias V --foot-contact V --foot-swing V\n"
         "  --kinematics V --encoder V   noise variances (see types.h)\n"
         "  --prior-orientation V --prior-velocity V --prior-position V\n"
         "  --prior-gyro-bias V --prior-acc-bias V\n"
         "  --gravity G               (default 9.81)\n"
         "  --initial-position X Y Z  initial IMU position (default 0 0 0)\n"
         "  --init base-identity      base frame aligned with the world (IIT DLS benchmark IEKF)\n"
         "  --fixed-dt DT             integrate every step with DT instead of the time stamps\n"
         "  --stats <json>            write run statistics\n"
         "  --state-log <csv>         every 10th step: t, gyro bias, acc bias (and for is: slip factors)\n";
}

std::vector<std::string> split(const std::string& line) {
  std::vector<std::string> out;
  std::string tok;
  std::stringstream ss(line);
  while (std::getline(ss, tok, ',')) out.push_back(tok);
  return out;
}

}  // namespace

int main(int argc, char** argv) {
  std::string method, robot_path, sensor_path, out_path, stats_path, state_log_path, init = "gravity";
  int init_samples = 1;
  bool oc = true, biases = true, oc_projection = false;
  InvariantSmootherParams is_params;
  MuseParams muse_params;
  std::string muse_config = "main";
  double muse_kp = -1.0, muse_ki = -1.0;
  bool muse_zero_stance = false, muse_no_mag = false;
  bool no_lever_arm = false, first_order = false, kaist_terms = false, euler_mean = false, stale_rot = false;
  LegOdometryNoise noise;
  LegOdometryPrior prior;
  double gravity = 9.81;
  Eigen::Vector3d initial_position = Eigen::Vector3d::Zero();
  double fixed_dt = 0.0;
  try {
    for (int i = 1; i < argc; ++i) {
      const std::string a = argv[i];
      auto next = [&]() -> std::string {
        if (i + 1 >= argc) throw std::runtime_error("missing value for " + a);
        return argv[++i];
      };
      auto num = [&]() { return std::stod(next()); };
      if (a == "--method") method = next();
      else if (a == "--robot") robot_path = next();
      else if (a == "--sensor") sensor_path = next();
      else if (a == "--out") out_path = next();
      else if (a == "--stats") stats_path = next();
      else if (a == "--state-log") state_log_path = next();
      else if (a == "--init") init = next();
      else if (a == "--init-samples") init_samples = std::stoi(next());
      else if (a == "--no-oc") oc = false;
      else if (a == "--window") is_params.window_size = std::stoi(next());
      else if (a == "--max-iterations") is_params.max_iterations = std::stoi(next());
      else if (a == "--max-backtracking") is_params.max_backtracking = std::stoi(next());
      else if (a == "--slip-rejection") is_params.slip_rejection = true;
      else if (a == "--contact-loop") is_params.contact_loop = true;
      else if (a == "--foot-slip") is_params.foot_slip = num();
      else if (a == "--is-foot-swing") is_params.foot_swing = num();
      else if (a == "--is-min-interval") is_params.min_state_interval = num();
      else if (a == "--oc-projection") oc_projection = true;
      else if (a == "--muse-config") muse_config = next();
      else if (a == "--muse-kp") muse_kp = num();
      else if (a == "--muse-ki") muse_ki = num();
      else if (a == "--muse-zero-stance-update") muse_zero_stance = true;
      else if (a == "--muse-no-pseudo-magnetometer") muse_no_mag = true;
      else if (a == "--no-bias") biases = false;
      else if (a == "--no-imu-lever-arm") no_lever_arm = true;
      else if (a == "--inekf-first-order") first_order = true;
      else if (a == "--inekf-kaist-terms") kaist_terms = true;
      else if (a == "--inekf-euler-mean") euler_mean = true;
      else if (a == "--inekf-stale-contact-rotation") stale_rot = true;
      else if (a == "--gyro") noise.gyro = num();
      else if (a == "--acc") noise.acc = num();
      else if (a == "--gyro-bias") noise.gyro_bias = num();
      else if (a == "--acc-bias") noise.acc_bias = num();
      else if (a == "--foot-contact") noise.foot_contact = num();
      else if (a == "--foot-swing") noise.foot_swing = num();
      else if (a == "--kinematics") noise.kinematics = num();
      else if (a == "--encoder") noise.encoder = num();
      else if (a == "--prior-orientation") prior.orientation = num();
      else if (a == "--prior-velocity") prior.velocity = num();
      else if (a == "--prior-position") prior.position = num();
      else if (a == "--prior-gyro-bias") prior.gyro_bias = num();
      else if (a == "--prior-acc-bias") prior.acc_bias = num();
      else if (a == "--gravity") gravity = num();
      else if (a == "--fixed-dt") fixed_dt = num();
      else if (a == "--initial-position") {
        initial_position.x() = num();
        initial_position.y() = num();
        initial_position.z() = num();
      }
      else if (a == "-h" || a == "--help") { usage(); return 0; }
      else throw std::runtime_error("unknown argument " + a);
    }
    if ((method != "inekf" && method != "bloesch" && method != "is" && method != "muse") || robot_path.empty() || sensor_path.empty() || out_path.empty()) {
      usage();
      return 2;
    }
    if (init != "gravity" && init != "identity" && init != "base-identity")
      throw std::runtime_error("--init must be gravity, identity or base-identity");

    const RobotConfig cfg = loadRobotConfig(robot_path);
    const UrdfModel model = UrdfModel::fromFile(cfg.urdf);
    const RobotKinematics kin(model, cfg);
    const int L = kin.numLegs();

    std::ifstream in(sensor_path);
    if (!in) throw std::runtime_error("cannot open " + sensor_path);
    std::string line;
    std::getline(in, line);
    const std::vector<std::string> header = split(line);
    std::map<std::string, int> col;
    for (size_t i = 0; i < header.size(); ++i) col[header[i]] = static_cast<int>(i);
    auto need = [&](const std::string& name) {
      const auto it = col.find(name);
      if (it == col.end()) throw std::runtime_error("sensor CSV has no column " + name);
      return it->second;
    };
    const int c_t = col.count("t") ? col["t"] : need("timestamp");
    const int c_w[3] = {need("imu_wx"), need("imu_wy"), need("imu_wz")};
    const int c_a[3] = {need("imu_ax"), need("imu_ay"), need("imu_az")};
    std::vector<std::vector<int>> c_q(L), c_qd(L);
    std::vector<int> c_contact(L);
    bool have_qdot = true;
    for (int l = 0; l < L; ++l) {
      for (const std::string& j : kin.chain(l).jointNames()) {
        c_q[l].push_back(need(cfg.joint_position_prefix + j));
        const auto it = col.find("joint_vel_" + j);
        if (it == col.end()) have_qdot = false;
        else c_qd[l].push_back(it->second);
      }
      c_contact[l] = need(cfg.legs[l].contact_column);
    }

    struct Row {
      double t;
      Eigen::Vector3d w, a;
      std::vector<FootMeasurement> feet;
    };
    auto parse = [&](const std::vector<std::string>& tok) {
      Row r;
      r.t = std::stod(tok.at(c_t));
      for (int k = 0; k < 3; ++k) {
        r.w[k] = std::stod(tok.at(c_w[k]));
        r.a[k] = std::stod(tok.at(c_a[k]));
      }
      r.feet.resize(L);
      for (int l = 0; l < L; ++l) {
        Eigen::VectorXd q(c_q[l].size());
        for (size_t k = 0; k < c_q[l].size(); ++k) q[k] = std::stod(tok.at(c_q[l][k]));
        const std::string& cs = tok.at(c_contact[l]);
        const bool contact = cs == "1" || cs == "True" || cs == "true" || (cs != "0" && cs != "False" && cs != "false" && std::stod(cs) != 0.0);
        if (have_qdot) {
          Eigen::VectorXd qd(c_qd[l].size());
          for (size_t k = 0; k < c_qd[l].size(); ++k) qd[k] = std::stod(tok.at(c_qd[l][k]));
          r.feet[l] = kin.foot(l, q, contact, noise.encoder, no_lever_arm, &qd);
        } else {
          r.feet[l] = kin.foot(l, q, contact, noise.encoder, no_lever_arm);
        }
      }
      return r;
    };

    if (method == "muse" && !have_qdot) throw std::runtime_error("--method muse needs joint_vel_* columns");
    std::vector<Row> rows;
    while (std::getline(in, line)) {
      if (line.empty()) continue;
      rows.push_back(parse(split(line)));
    }
    if (rows.size() < 2) throw std::runtime_error("sensor CSV has fewer than two rows");

    NavState x0;
    x0.p = initial_position;
    if (init == "base-identity") x0.R = kin.baseToImu().linear();  // base axes = world axes
    if (init == "gravity") {
      Eigen::Vector3d acc = Eigen::Vector3d::Zero();
      const int n0 = std::max(1, std::min<int>(init_samples, static_cast<int>(rows.size())));
      for (int i = 0; i < n0; ++i) acc += rows[i].a;
      x0.R = rotationFromGravity(acc / n0);
    }

    std::unique_ptr<BloeschEkf> bloesch;
    std::unique_ptr<ContactInekf> inekf;
    std::unique_ptr<InvariantSmoother> smoother;
    std::unique_ptr<Muse> muse;
    if (method == "muse") {
      MuseParams& p = muse_params;
      if (muse_config == "master") {
        // iit-DLSLab/muse master (Unitree): config/attitude_plugin.yaml,
        // config/proprioceptive_sensor_fusion.yaml.
        p.xkf_p0 = 1e-6;
        p.xkf_q = 1e-6;
        p.xkf_r_acc = 1e-3;
        p.xkf_r_mag = 16.0;
        p.fusion_p0_pos.setConstant(1e-3);
        p.fusion_p0_vel.setConstant(1e-4);
        p.fusion_q_pos.setConstant(1e-9);
        p.fusion_q_vel.setConstant(1e-9);
        p.fusion_r_vel.setConstant(1e-11);
      } else if (muse_config != "main") {
        throw std::runtime_error("--muse-config must be main or master");
      }
      if (muse_kp >= 0.0) p.nlo_kp = muse_kp;
      if (muse_ki >= 0.0) p.nlo_ki = muse_ki;
      p.zero_stance_update = muse_zero_stance;
      p.use_pseudo_magnetometer = !muse_no_mag;
      p.gravity = gravity;
      muse = std::make_unique<Muse>(L, p);
      muse->initialize(x0);
    } else if (method == "is") {
      InvariantSmootherParams& p = is_params;
      p.noise = noise;
      p.prior = prior;
      p.gravity = gravity;
      p.estimate_biases = biases;
      smoother = std::make_unique<InvariantSmoother>(L, p);
      smoother->initialize(x0, rows[0].feet, rows[0].t);
    } else if (method == "bloesch") {
      BloeschEkfParams p;
      p.noise = noise;
      p.prior = prior;
      p.gravity = gravity;
      p.observability_constrained = oc;
      p.oc_projection = oc_projection;
      p.estimate_biases = biases;
      bloesch = std::make_unique<BloeschEkf>(L, p);
      bloesch->initialize(x0, rows[0].feet);
    } else {
      ContactInekfParams p;
      p.noise = noise;
      p.prior = prior;
      p.gravity = gravity;
      p.estimate_biases = biases;
      p.first_order_discretisation = first_order;
      p.kaist_position_terms = kaist_terms;
      p.euler_mean = euler_mean;
      p.pre_correction_rotation_for_new_contacts = stale_rot;
      inekf = std::make_unique<ContactInekf>(L, p);
      inekf->initialize(x0);
      inekf->update(rows[0].feet);
    }

    std::ofstream out(out_path);
    if (!out) throw std::runtime_error("cannot write " + out_path);
    out << std::fixed;
    auto write = [&](double t, const NavState& s) {
      const Eigen::Quaterniond q(s.R);
      out << std::setprecision(9) << t << ' ' << s.p.x() << ' ' << s.p.y() << ' ' << s.p.z() << ' ' << q.x() << ' '
          << q.y() << ' ' << q.z() << ' ' << q.w() << '\n';
    };
    auto current = [&]() -> const NavState& {
      if (smoother) return smoother->state();
      if (muse) return muse->state();
      return bloesch ? bloesch->state() : inekf->state();
    };
    write(rows[0].t, current());
    std::ofstream state_log;
    if (!state_log_path.empty()) {
      state_log.open(state_log_path);
      if (!state_log) throw std::runtime_error("cannot write " + state_log_path);
      state_log << "t,bg_x,bg_y,bg_z,ba_x,ba_y,ba_z,slip_factors\n" << std::setprecision(12);
    }
    long iterations = 0, loops = 0, slips_window = 0;
    const auto t0 = std::chrono::steady_clock::now();
    for (size_t k = 1; k < rows.size(); ++k) {
      const double dt = fixed_dt > 0.0 ? fixed_dt : rows[k].t - rows[k - 1].t;
      if (muse) {
        muse->step(rows[k - 1].w, rows[k - 1].a, dt, rows[k].feet, rows[k].w);
        write(rows[k].t, muse->state());
      } else if (smoother) {
        smoother->addMeasurement(rows[k - 1].w, rows[k - 1].a, dt, rows[k].feet);
        iterations += smoother->lastIterations();
        loops += smoother->lastLoopFactors();
        write(rows[k].t, smoother->state());
        slips_window += smoother->lastSlipFactors();
      } else if (bloesch) {
        bloesch->predict(rows[k - 1].w, rows[k - 1].a, dt);
        bloesch->update(rows[k].feet);
        write(rows[k].t, bloesch->state());
      } else {
        inekf->predict(rows[k - 1].w, rows[k - 1].a, dt);
        inekf->update(rows[k].feet);
        write(rows[k].t, inekf->state());
      }
      if (state_log.is_open() && k % 10 == 0) {
        const NavState& s = current();
        state_log << rows[k].t;
        for (int j = 0; j < 3; ++j) state_log << ',' << s.gyro_bias[j];
        for (int j = 0; j < 3; ++j) state_log << ',' << s.acc_bias[j];
        state_log << ',' << slips_window << '\n';
        slips_window = 0;
      }
    }
    const double secs = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    const NavState& s = current();
    if (smoother)
      std::cerr << "is: mean Gauss-Newton iterations " << double(iterations) / (rows.size() - 1)
                << ", mean contact loops " << double(loops) / (rows.size() - 1) << "\n";
    std::cerr << method << ": " << rows.size() << " steps, " << secs * 1e6 / rows.size() << " us/step, final bg "
              << s.gyro_bias.transpose() << " ba " << s.acc_bias.transpose() << "\n";
    if (!stats_path.empty()) {
      std::ofstream st(stats_path);
      auto js = [](double v) { return std::isfinite(v) ? std::to_string(v) : std::string("null"); };
      st << std::setprecision(9) << "{\"method\": \"" << method << "\", \"steps\": " << rows.size()
         << ", \"seconds\": " << secs << ", \"us_per_step\": " << secs * 1e6 / rows.size()
         << ", \"final_gyro_bias\": [" << js(s.gyro_bias.x()) << ", " << js(s.gyro_bias.y()) << ", " << js(s.gyro_bias.z())
         << "], \"final_acc_bias\": [" << js(s.acc_bias.x()) << ", " << js(s.acc_bias.y()) << ", " << js(s.acc_bias.z()) << "]}\n";
    }
  } catch (const std::exception& e) {
    std::cerr << "error: " << e.what() << "\n";
    return 1;
  }
  return 0;
}
