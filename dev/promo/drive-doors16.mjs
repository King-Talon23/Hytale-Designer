// all 16 wardrobes opening one after another (3D door frames check). Captured into takes/doors16. Run under the game lock.
import { execFileSync, spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
const here = path.dirname(fileURLToPath(import.meta.url));
const tools = path.resolve(here, '../../../live-tools');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const mcp = calls => execFileSync('node', ['call.mjs', JSON.stringify(calls)], { cwd: tools, env: process.env }).toString().trim().split('\n').pop();
const P = 'KingTalon23';
const SETS = 'Tavern,Lumberjack,Temple_Dark,Ancient,Crude,Desert,Feran,Frozen_Castle,Human_Ruins,Jungle,Kweebec,Royal_Magic,Temple_Emerald,Temple_Light,Temple_Wind,Village'.split(',');
const T0 = Date.now(), log = s => console.log(((Date.now() - T0) / 1000).toFixed(2), s);
const pass = async (open, shut) => { for (const set of SETS) { log(set + ' ' + mcp([['openpage', { page: 'wardrobe', player: P, set }]]).slice(0, 60)); await sleep(open); mcp([['openpage', { page: 'close', player: P }]]); await sleep(shut); } };
mcp([['execute_command', { command: 'time set 6000' }]]);
await pass(1200, 300);   /* warm the pictures */
const cap = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'gamecap.ps1'), 'doors16', '62', '30'], { stdio: 'inherit' });
await sleep(1500); T0 === 0;
console.log('CAPTURE');
const t1 = Date.now(); for (const set of SETS) { console.log(((Date.now() - t1 + 1500) / 1000).toFixed(2), set); mcp([['openpage', { page: 'wardrobe', player: P, set }]]); await sleep(2300); mcp([['openpage', { page: 'close', player: P }]]); await sleep(500); }
await new Promise(r => cap.on('exit', r));
