#include "leg_odometry/urdf_kinematics.h"

#include <fstream>
#include <regex>
#include <sstream>
#include <stdexcept>

namespace leg_odometry {

namespace {

std::string attribute(const std::string& tag, const std::string& name) {
  const std::regex re("\\b" + name + "\\s*=\\s*\"([^\"]*)\"");
  std::smatch m;
  if (std::regex_search(tag, m, re)) return m[1].str();
  return {};
}

Eigen::Vector3d parseVector(const std::string& s, const Eigen::Vector3d& fallback) {
  if (s.empty()) return fallback;
  std::istringstream ss(s);
  Eigen::Vector3d v;
  if (!(ss >> v.x() >> v.y() >> v.z())) throw std::runtime_error("bad URDF vector: '" + s + "'");
  return v;
}

// First `<name .../>` or `<name ...>` tag inside `body`.
std::string firstTag(const std::string& body, const std::string& name) {
  const std::regex re("<" + name + "\\b[^>]*>");
  std::smatch m;
  if (std::regex_search(body, m, re)) return m[0].str();
  return {};
}

std::string stripComments(const std::string& xml) {
  std::string out;
  out.reserve(xml.size());
  size_t pos = 0;
  while (true) {
    const size_t start = xml.find("<!--", pos);
    if (start == std::string::npos) {
      out.append(xml, pos, std::string::npos);
      break;
    }
    out.append(xml, pos, start - pos);
    const size_t end = xml.find("-->", start + 4);
    if (end == std::string::npos) break;
    pos = end + 3;
  }
  return out;
}

}  // namespace

Eigen::Matrix3d rotationFromRpy(double roll, double pitch, double yaw) {
  return (Eigen::AngleAxisd(yaw, Eigen::Vector3d::UnitZ()) *
          Eigen::AngleAxisd(pitch, Eigen::Vector3d::UnitY()) *
          Eigen::AngleAxisd(roll, Eigen::Vector3d::UnitX()))
      .toRotationMatrix();
}

UrdfModel UrdfModel::fromFile(const std::string& path) {
  std::ifstream in(path);
  if (!in) throw std::runtime_error("cannot open URDF: " + path);
  std::stringstream ss;
  ss << in.rdbuf();
  return fromString(ss.str());
}

UrdfModel UrdfModel::fromString(const std::string& raw) {
  const std::string xml = stripComments(raw);
  UrdfModel model;
  size_t pos = 0;
  while (true) {
    const size_t start = xml.find("<joint", pos);
    if (start == std::string::npos) break;
    const char next = start + 6 < xml.size() ? xml[start + 6] : '\0';
    if (next != ' ' && next != '\t' && next != '\n' && next != '\r') {
      pos = start + 6;  // e.g. <joint_properties>
      continue;
    }
    const size_t head_end = xml.find('>', start);
    if (head_end == std::string::npos) throw std::runtime_error("unterminated <joint> tag");
    const std::string head = xml.substr(start, head_end - start + 1);
    std::string body;
    if (head.size() >= 2 && head[head.size() - 2] == '/') {
      pos = head_end + 1;
    } else {
      const size_t end = xml.find("</joint>", head_end);
      if (end == std::string::npos) throw std::runtime_error("missing </joint>");
      body = xml.substr(head_end + 1, end - head_end - 1);
      pos = end + 8;
    }
    UrdfJoint j;
    j.name = attribute(head, "name");
    j.type = attribute(head, "type");
    if (j.name.empty() || j.type.empty()) continue;  // e.g. transmission <joint name=..>
    j.parent = attribute(firstTag(body, "parent"), "link");
    j.child = attribute(firstTag(body, "child"), "link");
    if (j.parent.empty() || j.child.empty()) continue;
    const std::string origin = firstTag(body, "origin");
    const Eigen::Vector3d xyz = parseVector(attribute(origin, "xyz"), Eigen::Vector3d::Zero());
    const Eigen::Vector3d rpy = parseVector(attribute(origin, "rpy"), Eigen::Vector3d::Zero());
    j.origin.linear() = rotationFromRpy(rpy.x(), rpy.y(), rpy.z());
    j.origin.translation() = xyz;
    j.axis = parseVector(attribute(firstTag(body, "axis"), "xyz"), Eigen::Vector3d::UnitX());
    if (j.type != "fixed") j.axis.normalize();
    if (j.type != "fixed" && j.type != "revolute" && j.type != "continuous" && j.type != "prismatic") {
      throw std::runtime_error("unsupported URDF joint type '" + j.type + "' for " + j.name);
    }
    model.parent_joint_[j.child] = j.name;
    model.joints_[j.name] = j;
  }
  if (model.joints_.empty()) throw std::runtime_error("URDF has no joints");
  return model;
}

bool UrdfModel::hasLink(const std::string& link) const {
  if (parent_joint_.count(link)) return true;
  for (const auto& kv : joints_)
    if (kv.second.parent == link) return true;
  return false;
}

std::vector<const UrdfJoint*> UrdfModel::chain(const std::string& root, const std::string& tip) const {
  std::vector<const UrdfJoint*> reversed;
  std::string link = tip;
  while (link != root) {
    const auto it = parent_joint_.find(link);
    if (it == parent_joint_.end()) throw std::runtime_error("link '" + tip + "' is not below '" + root + "'");
    const UrdfJoint& j = joints_.at(it->second);
    reversed.push_back(&j);
    link = j.parent;
  }
  return {reversed.rbegin(), reversed.rend()};
}

Eigen::Isometry3d UrdfModel::fixedTransform(const std::string& root, const std::string& link) const {
  Eigen::Isometry3d T = Eigen::Isometry3d::Identity();
  for (const UrdfJoint* j : chain(root, link)) {
    if (j->type != "fixed") throw std::runtime_error("joint '" + j->name + "' between " + root + " and " + link + " is not fixed");
    T = T * j->origin;
  }
  return T;
}

LegChain::LegChain(const UrdfModel& model, const std::string& root, const std::string& foot) {
  for (const UrdfJoint* j : model.chain(root, foot)) {
    Step s;
    s.origin = j->origin;
    s.axis = j->axis;
    if (j->type != "fixed") {
      s.q_index = static_cast<int>(actuated_names_.size());
      s.prismatic = j->type == "prismatic";
      actuated_names_.push_back(j->name);
    }
    // Merge consecutive fixed joints into the next origin.
    if (s.q_index < 0 && !steps_.empty() && steps_.back().q_index < 0) {
      steps_.back().origin = steps_.back().origin * s.origin;
    } else {
      steps_.push_back(s);
    }
  }
}

void LegChain::compute(const Eigen::VectorXd& q, Eigen::Vector3d* position, Eigen::MatrixXd* jacobian) const {
  if (q.size() != dof()) throw std::runtime_error("LegChain::compute: wrong number of joint values");
  Eigen::Isometry3d T = Eigen::Isometry3d::Identity();
  std::vector<Eigen::Vector3d> axis_root(dof()), origin_root(dof());
  std::vector<bool> prismatic(dof(), false);
  for (const Step& s : steps_) {
    T = T * s.origin;
    if (s.q_index < 0) continue;
    const double qi = q[s.q_index];
    axis_root[s.q_index] = T.linear() * s.axis;
    origin_root[s.q_index] = T.translation();
    prismatic[s.q_index] = s.prismatic;
    Eigen::Isometry3d M = Eigen::Isometry3d::Identity();
    if (s.prismatic) {
      M.translation() = s.axis * qi;
    } else {
      M.linear() = Eigen::AngleAxisd(qi, s.axis).toRotationMatrix();
    }
    T = T * M;
  }
  const Eigen::Vector3d p = T.translation();
  if (position) *position = p;
  if (jacobian) {
    jacobian->resize(3, dof());
    for (int i = 0; i < dof(); ++i) {
      jacobian->col(i) = prismatic[i] ? axis_root[i] : Eigen::Vector3d(axis_root[i].cross(p - origin_root[i]));
    }
  }
}

}  // namespace leg_odometry
