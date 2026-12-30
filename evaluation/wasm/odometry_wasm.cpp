// WebAssembly front end of the odometry pipelines in papers/, for the 3D
// simulator (docs/simulator/lidar3d.html). The pipelines are compiled
// unchanged; only the parameters set here differ from their struct defaults,
// and they repeat what evaluation/src/pcd_dogfooding.cpp uses (its option
// defaults, or the profile named next to the method).
//
// Build: evaluation/wasm/build.sh

#include <Eigen/Core>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <functional>
#include <limits>
#include <map>
#include <memory>
#include <tuple>
#include <vector>

#include "adaptive_icp/adaptive_icp.h"
#include "genz_icp/genz_icp.h"
#include "gnc_lo/gnc_lo.h"
#include "imls_slam/imls_paper_odometry.h"
#include "kiss_icp/kiss_icp.h"
#include "litamin2/litamin2_odometry.h"
#include "student_t_lo/student_t_lo.h"
#include "tricp_lo/tricp_lo.h"

namespace {

using Points = std::vector<Eigen::Vector3d>;
namespace lz = localization_zoo;

struct Method {
  double leaf = 0.0;  // voxel filter in front of the method; 0 = raw scan
  std::size_t max_points = std::numeric_limits<std::size_t>::max();
  std::function<Eigen::Matrix4d(const Points&)> run;
  std::array<double, 16> pose{};
};

// Centroid per voxel in z, y, x order, as pcl::VoxelGrid in the harness.
Points voxelGrid(const Points& in, double leaf) {
  std::map<std::tuple<int, int, int>, std::pair<Eigen::Vector3d, int>> cells;
  for (const auto& p : in) {
    const std::tuple<int, int, int> key(static_cast<int>(std::floor(p.z() / leaf)),
                                        static_cast<int>(std::floor(p.y() / leaf)),
                                        static_cast<int>(std::floor(p.x() / leaf)));
    auto& c = cells.try_emplace(key, Eigen::Vector3d::Zero(), 0).first->second;
    c.first += p;
    ++c.second;
  }
  Points out;
  out.reserve(cells.size());
  for (const auto& [key, c] : cells) out.push_back(c.first / c.second);
  return out;
}

Points limitPoints(Points in, std::size_t max_points) {
  if (in.size() <= max_points) return in;
  Points out;
  out.reserve(max_points);
  const double step = static_cast<double>(in.size()) / static_cast<double>(max_points);
  for (std::size_t i = 0; i < max_points; ++i)
    out.push_back(in[std::min(static_cast<std::size_t>(i * step), in.size() - 1)]);
  return out;
}

// The harness defaults shared by the scan-to-map methods.
template <class P>
P common(int points_per_voxel) {
  P p;
  p.voxel_size = 1.0;
  p.max_points_per_voxel = points_per_voxel;
  p.local_map_radius = 60.0;
  p.map_cleanup_interval = 4;
  return p;
}

template <class Pipeline, class P>
void useFrames(Method* m, const P& params) {
  auto pipe = std::make_shared<Pipeline>(params);
  m->run = [pipe](const Points& pts) { return Eigen::Matrix4d(pipe->registerFrame(pts).pose); };
}

template <class Pipeline, class P>
void useScans(Method* m, const P& params) {
  auto pipe = std::make_shared<Pipeline>(params);
  m->run = [pipe](const Points& pts) { return Eigen::Matrix4d(pipe->process(pts).pose); };
}

std::vector<double> g_input;

}  // namespace

extern "C" {

// Room for n points as x, y, z doubles.
double* lz_input(int n) {
  g_input.resize(static_cast<std::size_t>(n) * 3);
  return g_input.data();
}

Method* lz_create(int id) {
  auto m = std::make_unique<Method>();
  m->leaf = 0.5;
  m->max_points = 4500;
  switch (id) {
    case 0: {  // --kiss-upstream-profile and the leaderboard row's mechanics
      auto p = common<lz::kiss_icp::KISSICPParams>(20);
      p.initial_threshold = 2.0;
      p.max_icp_iterations = 500;
      p.local_map_radius = 100.0;
      p.map_cleanup_interval = 1;
      p.neighbor_voxel_radius = 1;
      p.min_range = 0.0;
      p.convergence_criterion = 1e-4;
      p.registration_voxel_multiplier = 1.5;
      p.use_model_deviation_threshold = true;
      p.geman_mcclure_kernel = true;
      p.map_min_point_distance = 0.2236068;
      m->leaf = 0.0;
      m->max_points = std::numeric_limits<std::size_t>::max();
      useFrames<lz::kiss_icp::KISSICPPipeline>(m.get(), p);
      break;
    }
    case 1: {
      auto p = common<lz::genz_icp::GenZICPParams>(12);
      p.initial_threshold = 1.5;
      p.max_icp_iterations = 30;
      p.planarity_threshold = 0.55;
      useFrames<lz::genz_icp::GenZICPPipeline>(m.get(), p);
      break;
    }
    case 2: {
      auto p = common<lz::adaptive_icp::AdaptiveICPParams>(12);
      p.initial_threshold = 1.5;
      p.max_icp_iterations = 30;
      p.coarse_max_iterations = 8;
      p.planarity_threshold = 0.5;
      p.normal_min_neighbors = 5;
      p.density_percentile = 5.0;
      p.reliable_translation_tau = 1.5;
      p.motion_decay = 1.5;
      useFrames<lz::adaptive_icp::AdaptiveICPPipeline>(m.get(), p);
      break;
    }
    case 3:
      useFrames<lz::student_t_lo::StudentTLoPipeline>(
          m.get(), common<lz::student_t_lo::StudentTLoParams>(20));
      break;
    case 4:
      useFrames<lz::tricp_lo::TricpLoPipeline>(m.get(), common<lz::tricp_lo::TricpLoParams>(20));
      break;
    case 5: {
      auto p = common<lz::gnc_lo::GncLoParams>(20);
      p.normal_min_neighbors = 5;
      p.planarity_threshold = 0.5;
      p.max_correspondence_dist = 2.0;
      p.max_iterations = 20;
      p.gnc_truncation = 0.3;
      p.gnc_factor = 1.4;
      useFrames<lz::gnc_lo::GncLoPipeline>(m.get(), p);
      break;
    }
    case 6:  // --litamin2-paper-odometry
      m->leaf = 0.0;
      m->max_points = std::numeric_limits<std::size_t>::max();
      useScans<lz::litamin2::LiTAMIN2Odometry>(m.get(), lz::litamin2::LiTAMIN2OdometryParams());
      break;
    case 7:  // --imls-slam-paper-odometry
      m->leaf = 0.0;
      m->max_points = std::numeric_limits<std::size_t>::max();
      useScans<lz::imls_slam::ImlsPaperOdometry>(m.get(), lz::imls_slam::ImlsPaperParams());
      break;
    default:
      return nullptr;
  }
  return m.release();
}

// Registers the n points in the input buffer (sensor frame). Returns the pose
// world <- sensor, relative to the first scan, row by row.
const double* lz_process(Method* m, int n) {
  Points pts;
  pts.reserve(static_cast<std::size_t>(n));
  for (int i = 0; i < n; ++i) {
    const Eigen::Vector3d p(g_input[3 * i], g_input[3 * i + 1], g_input[3 * i + 2]);
    const double r = p.norm();
    if (r > 1.0 && r < 80.0) pts.push_back(p);  // the harness loader's range
  }
  if (m->leaf > 0.0) pts = voxelGrid(pts, m->leaf);
  pts = limitPoints(std::move(pts), m->max_points);
  const Eigen::Matrix4d T = m->run(pts);
  for (int r = 0; r < 4; ++r)
    for (int c = 0; c < 4; ++c) m->pose[static_cast<std::size_t>(r * 4 + c)] = T(r, c);
  return m->pose.data();
}

void lz_free(Method* m) { delete m; }

}  // extern "C"
