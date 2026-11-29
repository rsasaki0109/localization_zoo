cmake_minimum_required(VERSION 3.16)
project(leg_odometry LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
find_package(Eigen3 REQUIRED)
find_package(GTest REQUIRED)
enable_testing()

add_library(leg_odometry
  src/urdf_kinematics.cpp
  src/robot_model.cpp
  src/bloesch_ekf.cpp
  src/contact_inekf.cpp
  src/invariant_smoother.cpp
  src/muse.cpp
)
target_include_directories(leg_odometry PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_link_libraries(leg_odometry PUBLIC Eigen3::Eigen)

add_executable(leg_odometry_cli src/leg_odometry_cli.cpp)
target_link_libraries(leg_odometry_cli PRIVATE leg_odometry)

add_executable(test_leg_odometry test/test_leg_odometry.cpp)
target_link_libraries(test_leg_odometry PRIVATE leg_odometry GTest::gtest_main)
add_test(NAME test_leg_odometry COMMAND test_leg_odometry)
