#pragma once
// Orbit camera and matrix helpers shared by the D3D9 renderer, the overlay
// projection (players, markers) and the Linux unit tests.
// Row-vector convention (v * M), left-handed, like Direct3D 9.
#include <algorithm>
#include <array>
#include <cmath>

namespace lumismap {

using Mat4 = std::array<double, 16>;

inline Mat4 identity() { return {1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1}; }
inline Mat4 multiply(const Mat4& a, const Mat4& b) {
 Mat4 r{};
 for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) {
  double s = 0; for (int k = 0; k < 4; k++) s += a[i * 4 + k] * b[k * 4 + j]; r[i * 4 + j] = s;
 }
 return r;
}
inline Mat4 translation(double x, double y, double z) { Mat4 m = identity(); m[12] = x; m[13] = y; m[14] = z; return m; }

struct Vec3d { double x = 0, y = 0, z = 0; };
inline Vec3d sub(Vec3d a, Vec3d b) { return {a.x - b.x, a.y - b.y, a.z - b.z}; }
inline Vec3d cross(Vec3d a, Vec3d b) { return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x}; }
inline double dot(Vec3d a, Vec3d b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
inline Vec3d normalize(Vec3d v) { double l = std::sqrt(dot(v, v)); return l > 1e-12 ? Vec3d{v.x / l, v.y / l, v.z / l} : Vec3d{0, 0, 1}; }

inline Mat4 lookAtLH(Vec3d eye, Vec3d at, Vec3d up) {
 Vec3d z = normalize(sub(at, eye)), x = normalize(cross(up, z)), y = cross(z, x);
 return {x.x, y.x, z.x, 0, x.y, y.y, z.y, 0, x.z, y.z, z.z, 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1};
}
inline Mat4 perspectiveLH(double fovY, double aspect, double zn, double zf) {
 double h = 1 / std::tan(fovY / 2), w = h / aspect;
 return {w,0,0,0, 0,h,0,0, 0,0,zf / (zf - zn),1, 0,0,-zn * zf / (zf - zn),0};
}

// Orbit camera around a target point. yaw 0 looks toward +Z, pitch > 0 looks down.
struct OrbitCamera {
 double tx = 0, ty = 64, tz = 0;   // target (world coordinates)
 double yaw = 35, pitch = 45;      // degrees
 double distance = 140;            // blocks from target
 double fov = 50;                  // vertical degrees
 Vec3d eye() const {
  const double r = 3.14159265358979323846 / 180, cp = std::cos(pitch * r), sp = std::sin(pitch * r);
  return {tx - std::sin(yaw * r) * cp * distance, ty + sp * distance, tz - std::cos(yaw * r) * cp * distance};
 }
 // View matrix expressed relative to an integer origin to keep float precision far from 0,0.
 Mat4 view(double ox, double oy, double oz) const {
  Vec3d e = eye();
  Vec3d up{0, 1, 0};
  if (std::abs(std::abs(pitch) - 90) < 0.01) { const double r = 3.14159265358979323846 / 180; up = {std::sin(yaw * r), 0, std::cos(yaw * r)}; }
  return lookAtLH({e.x - ox, e.y - oy, e.z - oz}, {tx - ox, ty - oy, tz - oz}, up);
 }
 Mat4 projection(double aspect) const {
  const double zn = std::max(0.5, distance * 0.01), zf = std::max(600.0, distance * 6 + 700);
  return perspectiveLH(fov * 3.14159265358979323846 / 180, aspect, zn, zf);
 }
};

// Projects a world point to pixels inside (w,h). Returns false when behind the camera.
inline bool projectPoint(const Mat4& viewProj, double x, double y, double z, double w, double h, double& px, double& py, double& depth) {
 double cx = x * viewProj[0] + y * viewProj[4] + z * viewProj[8] + viewProj[12];
 double cy = x * viewProj[1] + y * viewProj[5] + z * viewProj[9] + viewProj[13];
 double cz = x * viewProj[2] + y * viewProj[6] + z * viewProj[10] + viewProj[14];
 double cw = x * viewProj[3] + y * viewProj[7] + z * viewProj[11] + viewProj[15];
 if (cw <= 1e-6) return false;
 px = (cx / cw * 0.5 + 0.5) * w; py = (0.5 - cy / cw * 0.5) * h; depth = cz / cw;
 return true;
}

// World-space ray through a pixel (relative to the same origin as the view matrix).
inline void pixelRay(const OrbitCamera& cam, double aspect, double u, double v, Vec3d& origin, Vec3d& dir) {
 const double r = 3.14159265358979323846 / 180;
 Vec3d e = cam.eye();
 Vec3d fwd = normalize(sub({cam.tx, cam.ty, cam.tz}, e));
 Vec3d up{0, 1, 0};
 if (std::abs(std::abs(cam.pitch) - 90) < 0.01) up = {std::sin(cam.yaw * r), 0, std::cos(cam.yaw * r)};
 Vec3d right = normalize(cross(up, fwd)), camUp = cross(fwd, right);
 double th = std::tan(cam.fov * r / 2);
 double sx = (u * 2 - 1) * th * aspect, sy = (1 - v * 2) * th;
 origin = e;
 dir = normalize({fwd.x + right.x * sx + camUp.x * sy, fwd.y + right.y * sx + camUp.y * sy, fwd.z + right.z * sx + camUp.z * sy});
}

// Six frustum planes from a view-projection matrix (row-vector convention).
struct Frustum {
 std::array<std::array<double, 4>, 6> planes{};
 explicit Frustum(const Mat4& m) {
  auto col = [&](int c, int r) { return m[r * 4 + c]; };
  for (int i = 0; i < 4; i++) {
   planes[0][i] = col(3, i) + col(0, i); planes[1][i] = col(3, i) - col(0, i);
   planes[2][i] = col(3, i) + col(1, i); planes[3][i] = col(3, i) - col(1, i);
   planes[4][i] = col(2, i);             planes[5][i] = col(3, i) - col(2, i);
  }
 }
 bool visible(double x0, double y0, double z0, double x1, double y1, double z1) const {
  for (const auto& p : planes) {
   double x = p[0] >= 0 ? x1 : x0, y = p[1] >= 0 ? y1 : y0, z = p[2] >= 0 ? z1 : z0;
   if (p[0] * x + p[1] * y + p[2] * z + p[3] < 0) return false;
  }
  return true;
 }
};

} // namespace lumismap
