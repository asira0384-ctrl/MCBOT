#pragma once
// LumisBot Map renderer (3D / 4D) on Direct3D 9.
//  * Railway only serves terrain data; all geometry is built on this PC
//    (MapMesher, background thread) and drawn by the GPU (MapRenderer).
//  * Per-chunk static vertex buffers are cached and reused; zoom, rotation
//    and panning never re-request or re-mesh terrain.
//  * Chunks outside the view frustum are skipped; distant 3D chunks use LOD.
#include <d3d9.h>
#include <condition_variable>
#include <unordered_set>
#include "map-mesh.h"
#include "map-camera.h"

struct MapMeshEntry { uint64_t key = 0; int lod = 1; std::shared_ptr<const lumismap::Mesh> mesh; };

// Shared between the mesher thread (writer) and the UI thread (reader).
struct MapMeshStore {
 std::mutex lock;
 std::map<lumismap::ChunkKey, MapMeshEntry> meshes;
 uint64_t version = 0;
 int pending = 0;            // chunks still waiting to be meshed
 double lastBuildMs = 0;     // last chunk mesh time
 std::string error;
 float groundAt(double x, double z, bool& ok) {
  std::lock_guard<std::mutex> g(lock);
  int cx = (int)std::floor(x / 16), cz = (int)std::floor(z / 16);
  auto it = meshes.find({cx, cz});
  ok = false;
  if (it == meshes.end() || !it->second.mesh) return 0;
  int lx = (int)std::floor(x) - cx * 16, lz = (int)std::floor(z) - cz * 16;
  float v = it->second.mesh->surface[lz * 16 + lx];
  ok = !std::isnan(v);
  return ok ? v : 0;
 }
};

class MapMesher {
 std::thread worker;
 std::mutex m;
 std::condition_variable cv;
 bool stopping = false, dirty = false;
 lumismap::Area area;
 lumismap::Params params;
 int centerX = 0, centerZ = 0, radius = 0;
 uint64_t serial = 0;
 HWND notify = nullptr;

 static int lodFor(const lumismap::Params& p, int d) { return p.mode == 4 ? 1 : d <= 3 ? 1 : d <= 5 ? 2 : 4; }
 static uint64_t columnId(const lumismap::Column* c) { return c ? c->serial : 0; }
 void run() {
  for (;;) {
   lumismap::Area a; lumismap::Params p; int cx, cz, r; uint64_t mine;
   {
    std::unique_lock<std::mutex> g(m);
    cv.wait(g, [&] { return stopping || dirty; });
    if (stopping) return;
    dirty = false; a = area; p = params; cx = centerX; cz = centerZ; r = radius; mine = serial;
   }
   // Desired chunks, nearest first.
   std::vector<std::pair<int, lumismap::ChunkKey>> order;
   for (int z = cz - r; z <= cz + r; z++) for (int x = cx - r; x <= cx + r; x++)
    if (a.count({x, z})) order.push_back({std::max(std::abs(x - cx), std::abs(z - cz)), {x, z}});
   std::sort(order.begin(), order.end());
   std::unordered_set<long long> wanted;
   for (auto& o : order) wanted.insert(((long long)o.second.first << 32) ^ (unsigned)o.second.second);
   {
    std::lock_guard<std::mutex> g(store->lock);
    for (auto it = store->meshes.begin(); it != store->meshes.end();)
     if (!wanted.count(((long long)it->first.first << 32) ^ (unsigned)it->first.second)) { it = store->meshes.erase(it); store->version++; }
     else ++it;
    store->pending = (int)order.size();
   }
   int done = 0;
   ULONGLONG lastNotify = GetTickCount64();
   for (auto& [distance, key] : order) {
    {
     std::lock_guard<std::mutex> g(m);
     if (stopping) return;
     if (serial != mine) break; // newer request: start again (finished chunks are kept)
    }
    lumismap::Params local = p; local.lod = lodFor(p, distance);
    uint64_t k = local.hash() * 1099511628211ull;
    for (int dz = -1; dz <= 1; dz++) for (int dx = -1; dx <= 1; dx++) {
     auto it = a.find({key.first + dx, key.second + dz});
     k = (k ^ columnId(it == a.end() ? nullptr : it->second.get())) * 1099511628211ull;
    }
    bool fresh;
    {
     std::lock_guard<std::mutex> g(store->lock);
     auto it = store->meshes.find(key);
     fresh = it == store->meshes.end() || it->second.key != k;
    }
    if (fresh) {
     auto started = std::chrono::steady_clock::now();
     std::shared_ptr<const lumismap::Mesh> mesh;
     std::string problem;
     try { mesh = std::make_shared<lumismap::Mesh>(lumismap::buildMesh(a, local, key.first, key.second)); }
     catch (const std::exception& e) { problem = e.what(); }
     double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - started).count();
     std::lock_guard<std::mutex> g(store->lock);
     if (mesh) store->meshes[key] = {k, local.lod, mesh};
     if (!problem.empty()) store->error = problem;
     store->lastBuildMs = ms;
     store->version++;
    }
    done++;
    { std::lock_guard<std::mutex> g(store->lock); store->pending = (int)order.size() - done; }
    if (fresh && notify && GetTickCount64() - lastNotify > 60) { lastNotify = GetTickCount64(); PostMessage(notify, WM_APP + 2, 0, 0); }
   }
   if (notify) PostMessage(notify, WM_APP + 2, 0, 0);
  }
 }
public:
 MapMeshStore* store = nullptr;
 explicit MapMesher(MapMeshStore* s) : store(s) {}
 ~MapMesher() { shutdown(); }
 void start(HWND window) {
  if (worker.joinable()) return;
  notify = window;
  worker = std::thread([this] { run(); });
 }
 void shutdown() {
  { std::lock_guard<std::mutex> g(m); stopping = true; }
  cv.notify_all();
  if (worker.joinable()) worker.join();
 }
 void submit(lumismap::Area a, const lumismap::Params& p, int cx, int cz, int r) {
  { std::lock_guard<std::mutex> g(m); area = std::move(a); params = p; centerX = cx; centerZ = cz; radius = r; serial++; dirty = true; }
  cv.notify_all();
 }
 // Re-mesh with new parameters using the terrain already received (no network).
 void reparam(const lumismap::Params& p) {
  { std::lock_guard<std::mutex> g(m); if (params.hash() == p.hash() || area.empty()) return; params = p; serial++; dirty = true; }
  cv.notify_all();
 }
 uint64_t paramsHash() { std::lock_guard<std::mutex> g(m); return params.hash(); }
};

struct MapRenderStats {
 std::string renderer = "not initialised", error;
 double renderMs = 0, uploadMs = 0;
 int renderedChunks = 0, cachedChunks = 0, frames = 0, errors = 0;
 size_t quads = 0, cacheBytes = 0;
 std::deque<ULONGLONG> frameTimes;
 int fps() const { ULONGLONG now = GetTickCount64(); int n = 0; for (auto t : frameTimes) if (now - t < 1000) n++; return n; }
};

class MapRenderer {
 template <class T> static void release(T*& p) { if (p) { p->Release(); p = nullptr; } }
 struct Batch { IDirect3DVertexBuffer9* vb = nullptr; UINT quads = 0; };
 struct GpuChunk { uint64_t key = 0; std::vector<Batch> opaque, translucent; float minY = 0, maxY = 0; size_t bytes = 0; };
 struct ColorVertex { float x, y, z; DWORD color; };
 struct ScreenVertex { float x, y, z, rhw; DWORD color; };
 static constexpr UINT QuadsPerBatch = 16384; // 65536 vertices, 16-bit indices

 IDirect3D9* api = nullptr;
 IDirect3DDevice9* device = nullptr;
 IDirect3DIndexBuffer9* quadIndices = nullptr;
 IDirect3DSurface9 *target = nullptr, *resolved = nullptr, *depth = nullptr, *readback = nullptr;
 D3DMULTISAMPLE_TYPE multisample = D3DMULTISAMPLE_NONE;
 D3DFORMAT depthFormat = D3DFMT_D16;
 int targetW = 0, targetH = 0;
 ULONGLONG retryAt = 0;
 std::map<lumismap::ChunkKey, GpuChunk> chunks;
 std::unique_ptr<Gdiplus::Bitmap> image;
 std::vector<BYTE> pixels;
 std::string signature;

 void releaseTargets() { release(target); release(resolved); release(depth); release(readback); targetW = targetH = 0; }
 void releaseChunks() {
  for (auto& [k, c] : chunks) { for (auto& b : c.opaque) release(b.vb); for (auto& b : c.translucent) release(b.vb); }
  chunks.clear();
 }
 void releaseAll() { releaseTargets(); releaseChunks(); release(quadIndices); release(device); signature.clear(); }

 bool initialize(HWND window) {
  if (device) {
   HRESULT state = device->TestCooperativeLevel();
   if (state == D3D_OK) return true;
   stats.errors++; stats.error = "Direct3D device lost (" + std::to_string((long)state) + ")";
   releaseAll();
  }
  if (GetTickCount64() < retryAt) return false;
  retryAt = GetTickCount64() + 5000;
  if (!api) api = Direct3DCreate9(D3D_SDK_VERSION);
  if (!api) { stats.error = "Direct3D 9 is not available"; stats.errors++; return false; }
  D3DCAPS9 caps{};
  api->GetDeviceCaps(D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, &caps);
  D3DADAPTER_IDENTIFIER9 id{};
  api->GetAdapterIdentifier(D3DADAPTER_DEFAULT, 0, &id);
  D3DPRESENT_PARAMETERS pp{};
  pp.Windowed = TRUE; pp.hDeviceWindow = window; pp.SwapEffect = D3DSWAPEFFECT_DISCARD;
  pp.BackBufferFormat = D3DFMT_UNKNOWN; pp.BackBufferWidth = 1; pp.BackBufferHeight = 1;
  const bool hardware = (caps.DevCaps & D3DDEVCAPS_HWTRANSFORMANDLIGHT) && caps.MaxVertexIndex >= 0xFFFF;
  // FPU_PRESERVE keeps double precision for the rest of the application.
  DWORD flags = D3DCREATE_FPU_PRESERVE | (hardware ? D3DCREATE_HARDWARE_VERTEXPROCESSING : D3DCREATE_SOFTWARE_VERTEXPROCESSING);
  HRESULT hr = api->CreateDevice(D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, window, flags, &pp, &device);
  if (FAILED(hr) && hardware) {
   flags = D3DCREATE_FPU_PRESERVE | D3DCREATE_SOFTWARE_VERTEXPROCESSING;
   hr = api->CreateDevice(D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, window, flags, &pp, &device);
  }
  if (FAILED(hr)) { device = nullptr; stats.errors++; stats.error = "CreateDevice failed (" + std::to_string((long)hr) + ")"; return false; }
  stats.renderer = std::string(id.Description) + ((flags & D3DCREATE_HARDWARE_VERTEXPROCESSING) ? " · D3D9 HAL · HW vertex" : " · D3D9 HAL · SW vertex");
  multisample = D3DMULTISAMPLE_NONE;
  for (auto type : {D3DMULTISAMPLE_4_SAMPLES, D3DMULTISAMPLE_2_SAMPLES})
   if (SUCCEEDED(api->CheckDeviceMultiSampleType(D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, D3DFMT_A8R8G8B8, TRUE, type, nullptr)) &&
       SUCCEEDED(api->CheckDeviceMultiSampleType(D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, D3DFMT_D24X8, TRUE, type, nullptr))) { multisample = type; break; }
  depthFormat = SUCCEEDED(api->CheckDeviceFormat(D3DADAPTER_DEFAULT, D3DDEVTYPE_HAL, D3DFMT_X8R8G8B8, D3DUSAGE_DEPTHSTENCIL, D3DRTYPE_SURFACE, D3DFMT_D24X8)) ? D3DFMT_D24X8 : D3DFMT_D16;
  if (depthFormat == D3DFMT_D16) multisample = D3DMULTISAMPLE_NONE;
  if (multisample != D3DMULTISAMPLE_NONE) stats.renderer += multisample == D3DMULTISAMPLE_4_SAMPLES ? " · MSAA 4x" : " · MSAA 2x";
  // One shared index buffer for every quad batch.
  if (FAILED(device->CreateIndexBuffer(QuadsPerBatch * 6 * sizeof(WORD), D3DUSAGE_WRITEONLY, D3DFMT_INDEX16, D3DPOOL_MANAGED, &quadIndices, nullptr))) {
   stats.errors++; stats.error = "CreateIndexBuffer failed"; releaseAll(); return false;
  }
  WORD* idx = nullptr;
  if (FAILED(quadIndices->Lock(0, 0, (void**)&idx, 0))) { releaseAll(); return false; }
  for (UINT q = 0; q < QuadsPerBatch; q++) {
   WORD b = (WORD)(q * 4);
   idx[q * 6 + 0] = b; idx[q * 6 + 1] = b + 1; idx[q * 6 + 2] = b + 2; idx[q * 6 + 3] = b; idx[q * 6 + 4] = b + 2; idx[q * 6 + 5] = b + 3;
  }
  quadIndices->Unlock();
  stats.error.clear();
  return true;
 }

 bool ensureTargets(int w, int h) {
  if (target && targetW == w && targetH == h) return true;
  releaseTargets();
  HRESULT hr = device->CreateRenderTarget(w, h, D3DFMT_A8R8G8B8, multisample, 0, FALSE, &target, nullptr);
  if (FAILED(hr) && multisample != D3DMULTISAMPLE_NONE) { multisample = D3DMULTISAMPLE_NONE; hr = device->CreateRenderTarget(w, h, D3DFMT_A8R8G8B8, multisample, 0, FALSE, &target, nullptr); }
  if (FAILED(hr) || FAILED(device->CreateDepthStencilSurface(w, h, depthFormat, multisample, 0, TRUE, &depth, nullptr)) ||
      (multisample != D3DMULTISAMPLE_NONE && FAILED(device->CreateRenderTarget(w, h, D3DFMT_A8R8G8B8, D3DMULTISAMPLE_NONE, 0, FALSE, &resolved, nullptr))) ||
      FAILED(device->CreateOffscreenPlainSurface(w, h, D3DFMT_A8R8G8B8, D3DPOOL_SYSTEMMEM, &readback, nullptr))) {
   stats.errors++; stats.error = "Render target " + std::to_string(w) + "x" + std::to_string(h) + " failed";
   releaseTargets(); return false;
  }
  targetW = w; targetH = h;
  return true;
 }

 bool upload(GpuChunk& gc, const lumismap::Mesh& mesh) {
  auto fill = [&](const std::vector<lumismap::Vertex>& v, std::vector<Batch>& out) {
   const size_t quads = v.size() / 4;
   for (size_t first = 0; first < quads; first += QuadsPerBatch) {
    UINT n = (UINT)std::min<size_t>(QuadsPerBatch, quads - first);
    Batch b; b.quads = n;
    UINT bytes = n * 4 * sizeof(ColorVertex);
    if (FAILED(device->CreateVertexBuffer(bytes, D3DUSAGE_WRITEONLY, D3DFVF_XYZ | D3DFVF_DIFFUSE, D3DPOOL_MANAGED, &b.vb, nullptr))) return false;
    void* dst = nullptr;
    if (FAILED(b.vb->Lock(0, bytes, &dst, 0))) { release(b.vb); return false; }
    static_assert(sizeof(ColorVertex) == sizeof(lumismap::Vertex), "vertex layout");
    std::memcpy(dst, v.data() + first * 4, bytes);
    b.vb->Unlock();
    gc.bytes += bytes;
    out.push_back(b);
   }
   return true;
  };
  return fill(mesh.opaque, gc.opaque) && fill(mesh.translucent, gc.translucent);
 }

public:
 MapRenderStats stats;
 lumismap::Mat4 viewProj = lumismap::identity();   // world-relative-to-origin * view * projection
 double originX = 0, originZ = 0;
 bool lastOk = false;

 ~MapRenderer() { releaseAll(); release(api); }
 const std::string& rendererName() const { return stats.renderer; }

 // Overlay projection in GUI units for the last rendered frame.
 bool project(double x, double y, double z, float left, float top, float w, float h, Gdiplus::PointF& out) const {
  double px, py, d;
  if (!lumismap::projectPoint(viewProj, x - originX, y, z - originZ, w, h, px, py, d) || d < 0 || d > 1) return false;
  out = Gdiplus::PointF(left + (float)px, top + (float)py);
  return true;
 }

 struct Section { int axis = 0; double pos = 0; bool keepAbove = false; double minY = -64, maxY = 319; double x0 = 0, z0 = 0, x1 = 0, z1 = 0; };

 bool draw(Gdiplus::Graphics& g, HWND window, float left, float top, float w, float h, float scale,
           const lumismap::OrbitCamera& cam, MapMeshStore& store, int mode, const Section& section) {
  const auto started = std::chrono::steady_clock::now();
  int pw = std::clamp((int)std::lround(w * scale), 64, 2048), ph = std::clamp((int)std::lround(h * scale), 64, 1536);
  originX = std::floor(cam.tx / 16) * 16; originZ = std::floor(cam.tz / 16) * 16;
  viewProj = lumismap::multiply(cam.view(originX, 0, originZ), cam.projection((double)pw / ph));
  // Gather the meshes snapshot.
  std::vector<std::pair<lumismap::ChunkKey, MapMeshEntry>> snapshot;
  uint64_t version;
  {
   std::lock_guard<std::mutex> l(store.lock);
   version = store.version;
   snapshot.assign(store.meshes.begin(), store.meshes.end());
  }
  char sig[256];
  std::snprintf(sig, sizeof sig, "%d:%d:%d:%.4f:%.4f:%.4f:%.3f:%.3f:%.3f:%llu:%d:%.2f:%d", pw, ph, mode, cam.tx, cam.ty, cam.tz, cam.yaw, cam.pitch,
                cam.distance, (unsigned long long)version, section.axis, section.pos, (int)section.keepAbove);
  if (image && lastOk && signature == sig) {
   g.DrawImage(image.get(), Gdiplus::RectF(left, top, w, h));
   return true;
  }
  if (!initialize(window) || !ensureTargets(pw, ph)) { lastOk = false; return false; }
  // Upload new or changed chunks, drop stale ones.
  auto uploadStart = std::chrono::steady_clock::now();
  std::set<lumismap::ChunkKey> present;
  for (auto& [key, entry] : snapshot) {
   present.insert(key);
   auto& gc = chunks[key];
   if (gc.key == entry.key && (gc.bytes || !entry.mesh || entry.mesh->quads() == 0)) continue;
   for (auto& b : gc.opaque) release(b.vb);
   for (auto& b : gc.translucent) release(b.vb);
   gc = GpuChunk{};
   gc.key = entry.key;
   if (!entry.mesh) continue;
   gc.minY = entry.mesh->minY; gc.maxY = entry.mesh->maxY;
   if (!upload(gc, *entry.mesh)) { stats.errors++; stats.error = "Vertex buffer upload failed"; }
  }
  for (auto it = chunks.begin(); it != chunks.end();) {
   if (present.count(it->first)) { ++it; continue; }
   for (auto& b : it->second.opaque) release(b.vb);
   for (auto& b : it->second.translucent) release(b.vb);
   it = chunks.erase(it);
  }
  stats.uploadMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - uploadStart).count();

  IDirect3DSurface9 *oldTarget = nullptr, *oldDepth = nullptr;
  device->GetRenderTarget(0, &oldTarget);
  device->GetDepthStencilSurface(&oldDepth);
  bool ok = SUCCEEDED(device->SetRenderTarget(0, target)) && SUCCEEDED(device->SetDepthStencilSurface(depth));
  const bool volume = mode == 4;
  const DWORD skyTop = volume ? D3DCOLOR_XRGB(14, 17, 26) : D3DCOLOR_XRGB(104, 156, 226);
  const DWORD skyLow = volume ? D3DCOLOR_XRGB(30, 36, 52) : D3DCOLOR_XRGB(196, 220, 240);
  int rendered = 0; size_t quads = 0;
  if (ok) {
   device->Clear(0, nullptr, D3DCLEAR_TARGET | D3DCLEAR_ZBUFFER, skyLow, 1.f, 0);
   ok = SUCCEEDED(device->BeginScene());
  }
  if (ok) {
   // Sky gradient.
   ScreenVertex sky[4] = {{0, 0, 1, 1, skyTop}, {(float)pw, 0, 1, 1, skyTop}, {0, (float)ph, 1, 1, skyLow}, {(float)pw, (float)ph, 1, 1, skyLow}};
   device->SetRenderState(D3DRS_ZENABLE, D3DZB_FALSE);
   device->SetRenderState(D3DRS_LIGHTING, FALSE);
   device->SetRenderState(D3DRS_FOGENABLE, FALSE);
   device->SetRenderState(D3DRS_ALPHABLENDENABLE, FALSE);
   device->SetRenderState(D3DRS_CULLMODE, D3DCULL_NONE);
   device->SetTexture(0, nullptr);
   device->SetTextureStageState(0, D3DTSS_COLOROP, D3DTOP_SELECTARG1);
   device->SetTextureStageState(0, D3DTSS_COLORARG1, D3DTA_DIFFUSE);
   device->SetTextureStageState(0, D3DTSS_ALPHAOP, D3DTOP_SELECTARG1);
   device->SetTextureStageState(0, D3DTSS_ALPHAARG1, D3DTA_DIFFUSE);
   device->SetFVF(D3DFVF_XYZRHW | D3DFVF_DIFFUSE);
   device->DrawPrimitiveUP(D3DPT_TRIANGLESTRIP, 2, sky, sizeof(ScreenVertex));

   auto toD3D = [](const lumismap::Mat4& m) { D3DMATRIX r; for (int i = 0; i < 16; i++) (&r._11)[i] = (float)m[i]; return r; };
   D3DMATRIX view = toD3D(cam.view(originX, 0, originZ)), proj = toD3D(cam.projection((double)pw / ph));
   device->SetTransform(D3DTS_VIEW, &view);
   device->SetTransform(D3DTS_PROJECTION, &proj);
   device->SetRenderState(D3DRS_ZENABLE, D3DZB_TRUE);
   device->SetRenderState(D3DRS_ZWRITEENABLE, TRUE);
   device->SetRenderState(D3DRS_ZFUNC, D3DCMP_LESSEQUAL);
   device->SetRenderState(D3DRS_SHADEMODE, D3DSHADE_GOURAUD);
   device->SetRenderState(D3DRS_DITHERENABLE, TRUE);
   device->SetRenderState(D3DRS_MULTISAMPLEANTIALIAS, multisample != D3DMULTISAMPLE_NONE);
   // Distance haze in 3D (vertex fog); 4D keeps full contrast for inspection.
   const float fogStart = (float)(cam.distance * 0.9 + 40), fogEnd = (float)(cam.distance * 2.6 + 160);
   device->SetRenderState(D3DRS_FOGENABLE, volume ? FALSE : TRUE);
   device->SetRenderState(D3DRS_FOGCOLOR, skyLow);
   device->SetRenderState(D3DRS_FOGTABLEMODE, D3DFOG_NONE);
   device->SetRenderState(D3DRS_FOGVERTEXMODE, D3DFOG_LINEAR);
   device->SetRenderState(D3DRS_RANGEFOGENABLE, TRUE);
   device->SetRenderState(D3DRS_FOGSTART, *(const DWORD*)&fogStart);
   device->SetRenderState(D3DRS_FOGEND, *(const DWORD*)&fogEnd);
   device->SetFVF(D3DFVF_XYZ | D3DFVF_DIFFUSE);
   device->SetIndices(quadIndices);
   lumismap::Frustum frustum(viewProj);
   struct Visible { const GpuChunk* chunk; D3DMATRIX world; double distance; };
   std::vector<Visible> visible;
   for (auto& [key, gc] : chunks) {
    const double x0 = key.first * 16.0 - originX, z0 = key.second * 16.0 - originZ;
    if (gc.opaque.empty() && gc.translucent.empty()) continue;
    if (!frustum.visible(x0, gc.minY - 1, z0, x0 + 16, gc.maxY + 1, z0 + 16)) continue;
    D3DMATRIX world = toD3D(lumismap::translation(x0, 0, z0));
    auto e = cam.eye();
    double dx = x0 + 8 - (e.x - originX), dz = z0 + 8 - (e.z - originZ);
    visible.push_back({&gc, world, dx * dx + dz * dz});
   }
   for (auto& v : visible) {
    device->SetTransform(D3DTS_WORLD, &v.world);
    for (auto& b : v.chunk->opaque) {
     device->SetStreamSource(0, b.vb, 0, sizeof(ColorVertex));
     device->DrawIndexedPrimitive(D3DPT_TRIANGLELIST, 0, 0, b.quads * 4, 0, b.quads * 2);
     quads += b.quads;
    }
    rendered++;
   }
   // Translucent water / glass back to front without depth writes.
   std::sort(visible.begin(), visible.end(), [](const Visible& a, const Visible& b) { return a.distance > b.distance; });
   device->SetRenderState(D3DRS_ALPHABLENDENABLE, TRUE);
   device->SetRenderState(D3DRS_SRCBLEND, D3DBLEND_SRCALPHA);
   device->SetRenderState(D3DRS_DESTBLEND, D3DBLEND_INVSRCALPHA);
   device->SetRenderState(D3DRS_ZWRITEENABLE, FALSE);
   for (auto& v : visible) {
    if (v.chunk->translucent.empty()) continue;
    device->SetTransform(D3DTS_WORLD, &v.world);
    for (auto& b : v.chunk->translucent) {
     device->SetStreamSource(0, b.vb, 0, sizeof(ColorVertex));
     device->DrawIndexedPrimitive(D3DPT_TRIANGLELIST, 0, 0, b.quads * 4, 0, b.quads * 2);
     quads += b.quads;
    }
   }
   // 4D guides: altitude range box and section plane outline.
   if (volume && section.x1 > section.x0) {
    D3DMATRIX identity = toD3D(lumismap::identity());
    device->SetTransform(D3DTS_WORLD, &identity);
    device->SetRenderState(D3DRS_FOGENABLE, FALSE);
    std::vector<ColorVertex> lines;
    auto line = [&](double ax, double ay, double az, double bx, double by, double bz, DWORD c) {
     lines.push_back({(float)(ax - originX), (float)ay, (float)(az - originZ), c});
     lines.push_back({(float)(bx - originX), (float)by, (float)(bz - originZ), c});
    };
    const DWORD frame = D3DCOLOR_ARGB(120, 140, 170, 220), cut = D3DCOLOR_ARGB(230, 255, 210, 90);
    double x0 = section.x0, x1 = section.x1, z0 = section.z0, z1 = section.z1, y0 = section.minY, y1 = section.maxY + 1;
    for (double y : {y0, y1}) { line(x0, y, z0, x1, y, z0, frame); line(x1, y, z0, x1, y, z1, frame); line(x1, y, z1, x0, y, z1, frame); line(x0, y, z1, x0, y, z0, frame); }
    for (double x : {x0, x1}) for (double z : {z0, z1}) line(x, y0, z, x, y1, z, frame);
    const double plane = section.pos + (section.keepAbove ? 0 : 1);
    if (section.axis == 1) { double x = plane; line(x, y0, z0, x, y1, z0, cut); line(x, y1, z0, x, y1, z1, cut); line(x, y1, z1, x, y0, z1, cut); line(x, y0, z1, x, y0, z0, cut); }
    if (section.axis == 2) { double y = plane; line(x0, y, z0, x1, y, z0, cut); line(x1, y, z0, x1, y, z1, cut); line(x1, y, z1, x0, y, z1, cut); line(x0, y, z1, x0, y, z0, cut); }
    if (section.axis == 3) { double z = plane; line(x0, y0, z, x1, y0, z, cut); line(x1, y0, z, x1, y1, z, cut); line(x1, y1, z, x0, y1, z, cut); line(x0, y1, z, x0, y0, z, cut); }
    device->SetRenderState(D3DRS_ZENABLE, D3DZB_FALSE);
    if (!lines.empty()) device->DrawPrimitiveUP(D3DPT_LINELIST, (UINT)lines.size() / 2, lines.data(), sizeof(ColorVertex));
   }
   device->SetRenderState(D3DRS_ALPHABLENDENABLE, FALSE);
   device->SetRenderState(D3DRS_ZWRITEENABLE, TRUE);
   device->SetRenderState(D3DRS_ZENABLE, D3DZB_TRUE);
   device->EndScene();
  }
  IDirect3DSurface9* source = target;
  if (ok && resolved) { ok = SUCCEEDED(device->StretchRect(target, nullptr, resolved, nullptr, D3DTEXF_NONE)); source = resolved; }
  device->SetRenderTarget(0, oldTarget);
  device->SetDepthStencilSurface(oldDepth);
  release(oldTarget); release(oldDepth);
  D3DLOCKED_RECT lock{};
  if (!ok || FAILED(device->GetRenderTargetData(source, readback)) || FAILED(readback->LockRect(&lock, nullptr, D3DLOCK_READONLY))) {
   stats.errors++; stats.error = "GPU frame readback failed"; lastOk = false; releaseTargets(); return false;
  }
  image.reset();
  pixels.resize((size_t)pw * ph * 4);
  for (int y = 0; y < ph; y++) std::memcpy(pixels.data() + (size_t)y * pw * 4, (const BYTE*)lock.pBits + (size_t)y * lock.Pitch, (size_t)pw * 4);
  readback->UnlockRect();
  image = std::make_unique<Gdiplus::Bitmap>(pw, ph, pw * 4, PixelFormat32bppRGB, pixels.data());
  if (image->GetLastStatus() != Gdiplus::Ok) { stats.errors++; stats.error = "Bitmap creation failed"; lastOk = false; return false; }
  signature = sig;
  lastOk = true;
  stats.renderedChunks = rendered; stats.quads = quads; stats.cachedChunks = (int)chunks.size();
  stats.cacheBytes = 0; for (auto& [k, c] : chunks) stats.cacheBytes += c.bytes;
  stats.renderMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - started).count();
  stats.frames++;
  ULONGLONG now = GetTickCount64();
  stats.frameTimes.push_back(now);
  while (!stats.frameTimes.empty() && now - stats.frameTimes.front() > 1000) stats.frameTimes.pop_front();
  auto saved = g.GetInterpolationMode();
  g.SetInterpolationMode(Gdiplus::InterpolationModeHighQualityBilinear);
  g.DrawImage(image.get(), Gdiplus::RectF(left, top, w, h));
  g.SetInterpolationMode(saved);
  return true;
 }
 // Forget cached geometry (used when switching world/dimension).
 void clearGeometry() { releaseChunks(); signature.clear(); }
};
