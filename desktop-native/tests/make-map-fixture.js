'use strict';
// Builds a deterministic terrain-map reply (same JSON format as
// GET /api/desktop/terrain-map) for native map tests and the preview harness.
// Uses the real backend encoder from web/server/map-atlas.js.
// Usage: node make-map-fixture.js out.json [overworld|nether] [radius]
const fs = require('node:fs');
const path = require('node:path');
const { MapAtlas } = require(path.join(__dirname, '../../web/server/map-atlas.js'));
const encode = MapAtlas.prototype.encode;
const [out = 'map-fixture.json', kind = 'overworld', radiusText = '4'] = process.argv.slice(2);
const radius = Number(radiusText);
const nether = kind === 'nether';
const minY = nether ? 0 : -64, maxY = nether ? 127 : 319;

function noise(x, z) {
 return Math.sin(x * 0.045) * 9 + Math.cos(z * 0.038) * 8 + Math.sin((x + z) * 0.11) * 3 + Math.cos((x - z) * 0.07) * 4;
}
function hash(x, z) { let h = (x * 374761393 + z * 668265263) | 0; h = (h ^ (h >>> 13)) * 1274126177; return ((h ^ (h >>> 16)) >>> 0) / 4294967295; }

function block(x, y, z) {
 if (nether) {
  if (y === 0 || y === 127 || (y <= 4 && hash(x * 3 + y, z) < 0.5) || (y >= 123 && hash(x, z * 5 + y) < 0.5)) return 'bedrock';
  const floor = 32 + Math.round(noise(x, z) * 0.6), roof = 96 + Math.round(noise(z, x) * 0.5);
  if (y <= 31 && y > floor) return 'lava';
  if (y <= floor) return y > floor - 2 && hash(x, z) < 0.3 ? 'soul_sand' : 'netherrack';
  if (y >= roof) return y === roof && hash(x, z) < 0.1 ? 'glowstone' : 'netherrack';
  return 'air';
 }
 if (y === -64) return 'bedrock';
 if (y <= -60 && hash(x * 7 + y, z) < 0.45) return 'bedrock';
 const h = 68 + Math.round(noise(x, z));
 // A cave tunnel under the hills.
 const cave = Math.abs(Math.sin(x * 0.08) * 10 + 20 - y) < 2.4 && Math.abs(z - 8 - Math.sin(x * 0.05) * 12) < 2.6 && y < h - 5;
 if (cave) return 'air';
 const waterLevel = 63, lake = h <= waterLevel;
 if (lake && y > h && y <= waterLevel) return 'water';
 if (lake && y <= h && y > h - 3) return 'sand';
 if (y < h - 4) {
  if (y < 0) return hash(x + y, z) < 0.02 ? 'deepslate_diamond_ore' : 'deepslate';
  return hash(x * 13 + y, z) < 0.015 ? 'iron_ore' : hash(x, z * 17 + y) < 0.02 ? 'coal_ore' : 'stone';
 }
 if (y < h) return 'dirt';
 if (y === h) return h > 76 ? 'stone' : 'grass_block';
 // House (oak planks walls, cobblestone floor, spruce roof).
 const hx = x + 22, hz = z - 14;
 if (hx >= 0 && hx <= 8 && hz >= 0 && hz <= 6) {
  const base = 68 + Math.round(noise(-22, 14));
  if (y > h && y <= base + 4) {
   const wall = hx === 0 || hx === 8 || hz === 0 || hz === 6;
   if (wall && !(hz === 0 && hx === 4 && y <= base + 2) && !(hx === 0 && hz === 3 && y === base + 2)) return 'oak_planks';
   return 'air';
  }
  if (y === base + 5) return 'spruce_planks';
 }
 // Trees.
 for (let tx = x - 2; tx <= x + 2; tx++) for (let tz = z - 2; tz <= z + 2; tz++) {
  if (hash(tx, tz) > 0.012 || 68 + Math.round(noise(tx, tz)) <= 64) continue;
  const th = 68 + Math.round(noise(tx, tz));
  if (th > 76) continue;
  if (tx === x && tz === z && y > th && y <= th + 5) return 'oak_log';
  const dy = y - (th + 5);
  if (dy >= -2 && dy <= 1 && Math.abs(tx - x) + Math.abs(tz - z) <= (dy === 1 ? 1 : 3) && !(tx === x && tz === z && dy < 1)) return 'oak_leaves';
 }
 if (y === h + 1 && hash(x * 5, z * 3) < 0.15) return 'short_grass';
 return 'air';
}

const chunks = [];
for (let cz = -radius; cz <= radius; cz++) for (let cx = -radius; cx <= radius; cx++) {
 const sections = {};
 for (let sy = Math.floor(minY / 16); sy <= Math.floor(maxY / 16); sy++) {
  // Leave one section unreceived to prove unknown terrain is never generated.
  if (!nether && cx === radius && cz === radius && sy === 4) continue;
  const cells = [];
  for (let y = 0; y < 16; y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) cells.push(block(cx * 16 + x, sy * 16 + y, cz * 16 + z));
  sections[sy] = encode.call(null, cells);
 }
 chunks.push({ x: cx, z: cz, sections, allowed: true, source: 'archive' });
}
const players = [
 { name: 'LumisBot', own: true, position: { x: 4.5, y: 70, z: 6.5 }, dimension: nether ? 1 : 0, relation: 'friend' },
 { name: 'FriendSteve', own: false, position: { x: -18.5, y: 72, z: 22.5 }, dimension: nether ? 1 : 0, relation: 'friend', botId: 1 },
 { name: 'Visitor', own: false, position: { x: 30.5, y: 66, z: -12.5 }, dimension: nether ? 1 : 0, relation: 'neutral', botId: 1 },
];
const reply = { epoch: 'fixture', dimension: nether ? 1 : 0, minY, maxY, chunks, revisions: chunks.map((_, i) => 'r' + i), players,
 scopes: [{ x1: -radius * 16, x2: radius * 16 + 15, z1: -radius * 16, z2: radius * 16 + 15 }],
 markers: [{ type: 'Waypoint', name: 'Home', x: -18, y: 72, z: 18, dimension: 0 }],
 status: { liveChunks: 0, archivedChunks: chunks.length, scopeConfigured: true } };
fs.writeFileSync(out, JSON.stringify(reply));
console.log('wrote', out, chunks.length, 'chunks');
