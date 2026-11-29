// Runs the attitude estimator (NLO + XKF) of the authors' public MUSE code
// (iit-DLSLab/muse, branch main, BSD-3-Clause; headers fetched by run.sh, not
// committed) on a GrandTour sensor CSV, the way its attitude plugin calls it:
// gyro and accelerometer rotated by base_R_imu = diag(-1, 1, -1), the
// pseudo-magnetometer m_b = R_hat_prev^T m_n.  Writes the IMU attitude as TUM
// (position columns zero) and prints the gyro bias every 4000 samples.
//   muse_code_attitude <sensor.csv> <out.tum>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <sstream>
#include <vector>
#include "state_estimator/lib.hpp"
#include "state_estimator/Models/attitude_bias_XKF.hpp"
using namespace state_estimator;
int main(int argc, char** argv) {
  using namespace std;
  ifstream in(argv[1]); string line; getline(in, line);
  ofstream out(argv[2]); out << fixed << setprecision(9);
  Eigen::Matrix3d bRi = Eigen::Vector3d(-1, 1, -1).asDiagonal();
  Eigen::Vector7d x0; x0 << 1, 0, 0, 0, 0, 0, 0;
  // config/attitude_plugin.yaml of branch main (ANYmal defaults).
  Eigen::Matrix6d P0 = Eigen::Matrix6d::Identity() * 1e-12, Q = Eigen::Matrix6d::Identity() * 1e-15, R = Eigen::Matrix6d::Identity() * 1e-10;
  Eigen::Vector3d fn(0, 0, 9.81), mn(0.577, 0.577, 0.577);
  AttitudeBiasXKF* xkf = nullptr;  // namespace fixed below by sed if needed
  long k = 0;
  Eigen::Vector4d qprev = x0.head(4);
  while (getline(in, line)) {
    stringstream ss(line); string tok; vector<double> v;
    while (getline(ss, tok, ',')) v.push_back(stod(tok));
    Eigen::Vector3d w = bRi * Eigen::Vector3d(v[1], v[2], v[3]), a = bRi * Eigen::Vector3d(v[4], v[5], v[6]);
    if (!xkf) { xkf = new AttitudeBiasXKF(v[0], x0, P0, Q, R, fn, mn, 0.02, 10.0); }
    Eigen::Vector3d mb = calc_Rquat(qprev).transpose() * mn;
    Eigen::Vector6d z; z << a, mb;
    xkf->update(v[0], w, z);
    Eigen::Vector7d x = xkf->getX(); qprev = x.head(4);
    // base attitude (w x y z) -> IMU attitude
    Eigen::Matrix3d Rwb = calc_Rquat(x.head(4));
    Eigen::Quaterniond q(Rwb * bRi);
    out << v[0] << " 0 0 0 " << q.x() << ' ' << q.y() << ' ' << q.z() << ' ' << q.w() << '\n';
    if (++k % 4000 == 0) cout << k << " b " << x.tail(3).transpose() << "\n";
  }
}
