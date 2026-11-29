#include "leg_odometry/robot_model.h"

#include <fstream>
#include <sstream>
#include <stdexcept>

namespace leg_odometry {

RobotConfig loadRobotConfig(const std::string& path) {
  std::ifstream in(path);
  if (!in) throw std::runtime_error("cannot open robot config: " + path);
  RobotConfig cfg;
  std::string line;
  const size_t slash = path.find_last_of('/');
  const std::string dir = slash == std::string::npos ? "" : path.substr(0, slash + 1);
  while (std::getline(in, line)) {
    const size_t hash = line.find('#');
    if (hash != std::string::npos) line.resize(hash);
    std::istringstream ss(line);
    std::string key;
    if (!(ss >> key)) continue;
    if (key == "urdf") {
      ss >> cfg.urdf;
      if (!cfg.urdf.empty() && cfg.urdf[0] != '/') cfg.urdf = dir + cfg.urdf;
    } else if (key == "base_link") {
      ss >> cfg.base_link;
    } else if (key == "imu_link") {
      ss >> cfg.imu_link;
    } else if (key == "joint_position_prefix") {
      ss >> cfg.joint_position_prefix;
    } else if (key == "leg") {
      LegSpec leg;
      if (!(ss >> leg.name >> leg.foot_frame >> leg.contact_column)) throw std::runtime_error("bad leg line: " + line);
      cfg.legs.push_back(leg);
    } else {
      throw std::runtime_error("unknown robot config key: " + key);
    }
  }
  if (cfg.urdf.empty() || cfg.legs.empty()) throw std::runtime_error("robot config needs urdf and legs: " + path);
  return cfg;
}

RobotKinematics::RobotKinematics(const UrdfModel& model, const RobotConfig& config) {
  for (const LegSpec& leg : config.legs) chains_.emplace_back(model, config.base_link, leg.foot_frame);
  if (!config.imu_link.empty()) T_base_imu_ = model.fixedTransform(config.base_link, config.imu_link);
}

FootMeasurement RobotKinematics::foot(int leg, const Eigen::VectorXd& q, bool contact, double encoder_variance,
                                      bool ignore_lever_arm, const Eigen::VectorXd* qdot) const {
  Eigen::Vector3d p_base;
  Eigen::MatrixXd J_base;
  chains_[leg].compute(q, &p_base, &J_base);
  const Eigen::Matrix3d R_bi = T_base_imu_.linear();
  FootMeasurement m;
  m.contact = contact;
  m.position = R_bi.transpose() * (ignore_lever_arm ? p_base : Eigen::Vector3d(p_base - T_base_imu_.translation()));
  const Eigen::MatrixXd J = R_bi.transpose() * J_base;
  m.encoder_covariance = encoder_variance * J * J.transpose();
  if (qdot) m.velocity = J * (*qdot);
  return m;
}

}  // namespace leg_odometry
