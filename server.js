const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const initSqlJs = require('sql.js');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.RAILWAY_VOLUME_MOUNT_PATH || __dirname;
const DB_PATH = path.join(DATA_DIR, 'game.db');
const PUBLIC = __dirname;

const FIXED_TEAMS = [
  { idx: 0, name: 'Automation/DATA MNV',  color: '#7C3AED', textColor: '#fff', password: 'auto2026'         },
  { idx: 1, name: 'Contrats Maintenance', color: '#DB2777', textColor: '#fff', password: 'contratmaint2026'  },
  { idx: 2, name: 'Indemnisation',        color: '#0891B2', textColor: '#fff', password: 'indim2026'         },
  { idx: 3, name: 'SCG',                  color: '#059669', textColor: '#fff', password: 'datamnv2026'       },
  { idx: 4, name: 'Contrats Projet',      color: '#9333EA', textColor: '#fff', password: 'contratproj2026'   },
  { idx: 5, name: 'IARD/SANTE',           color: '#DC2626', textColor: '#fff', password: 'iard2026'          }
];
const ADMIN_PASSWORD    = 'admin123';
const APPROVER_PASSWORD = 'approver123';

let db = null;

async function initDB() {
  const SQL = await initSqlJs();
  
  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }
  
  db.run(`PRAGMA foreign_keys = ON;`);
  db.run(`
    CREATE TABLE IF NOT EXISTS game (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS teams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      idx INTEGER NOT NULL UNIQUE,
      name TEXT NOT NULL,
      color TEXT NOT NULL,
      text_color TEXT NOT NULL,
      points INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS completions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      team_id INTEGER NOT NULL,
      subproc_id INTEGER NOT NULL,
      answer TEXT,
      completed_at TEXT DEFAULT (datetime('now')),
      UNIQUE(team_id, subproc_id),
      FOREIGN KEY (team_id) REFERENCES teams(id)
    );
    CREATE TABLE IF NOT EXISTS suggestions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      subproc_id INTEGER NOT NULL,
      team_id INTEGER NOT NULL,
      team_name TEXT NOT NULL,
      team_color TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (team_id) REFERENCES teams(id)
    );
  `);
  
  db.run(`ALTER TABLE teams ADD COLUMN password TEXT`);
  db.run(`ALTER TABLE completions ADD COLUMN approval TEXT DEFAULT 'none'`);
  db.run(`ALTER TABLE completions ADD COLUMN approved_at TEXT`);
  
  const gameRow = db.exec('SELECT id FROM game WHERE id = 1');
  if (!gameRow || gameRow.length === 0) {
    db.run('INSERT INTO game (id) VALUES (1)');
  }
  
  FIXED_TEAMS.forEach(t => {
    const existing = db.exec('SELECT id FROM teams WHERE idx = ?', [t.idx]);
    if (!existing || existing.length === 0) {
      db.run('INSERT INTO teams (idx, name, color, text_color, password) VALUES (?, ?, ?, ?, ?)',
        [t.idx, t.name, t.color, t.textColor, t.password]);
    } else {
      db.run('UPDATE teams SET name = ?, color = ?, text_color = ?, password = COALESCE(NULLIF(password, \'\'), ?) WHERE idx = ?',
        [t.name, t.color, t.textColor, t.password, t.idx]);
    }
  });
  
  saveDB();
}

function saveDB() {
  if (db) {
    const data = db.export();
    const buffer = Buffer.from(data);
    fs.writeFileSync(DB_PATH, buffer);
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml'
};

function json(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(data));
}
function err(res, msg, status = 400) { json(res, { error: msg }, status); }
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch(e) { reject(e); } });
    req.on('error', reject);
  });
}
function serveFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  fs.readFile(filePath, (e, data) => {
    if (e) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'text/plain' });
    res.end(data);
  });
}

function getTeams(res) {
  try {
    const result = db.exec('SELECT * FROM teams ORDER BY idx');
    const teams = result.length > 0 ? result[0].values : [];
    const cols = result.length > 0 ? result[0].columns : [];
    
    const output = teams.map(row => {
      const teamObj = {};
      cols.forEach((col, i) => teamObj[col] = row[i]);
      
      const compResult = db.exec('SELECT subproc_id, answer, approval FROM completions WHERE team_id = ?', [teamObj.id]);
      const completions = compResult.length > 0 ? compResult[0].values : [];
      const compCols = compResult.length > 0 ? compResult[0].columns : [];
      
      const completed = {}, answers = {}, approvals = {};
      completions.forEach(cRow => {
        const c = {};
        compCols.forEach((col, i) => c[col] = cRow[i]);
        completed[c.subproc_id] = true;
        answers[c.subproc_id] = c.answer;
        approvals[c.subproc_id] = c.approval || 'none';
      });
      
      return { id: teamObj.id, idx: teamObj.idx, name: teamObj.name, color: teamObj.color, text_color: teamObj.text_color, points: teamObj.points, completed, answers, approvals };
    });
    json(res, output);
  } catch(e) { err(res, e.message); }
}

function loginTeam(res, body) {
  try {
    const { idx, password } = body;
    if (idx === undefined || !password) return err(res, 'idx and password required', 400);
    
    const result = db.exec('SELECT * FROM teams WHERE idx = ?', [idx]);
    if (!result || result.length === 0) return err(res, 'Team not found', 404);
    
    const cols = result[0].columns;
    const row = result[0].values[0];
    const team = {};
    cols.forEach((col, i) => team[col] = row[i]);
    
    const currentPw = team.password || (FIXED_TEAMS.find(t => t.idx === idx) || {}).password;
    if (password !== currentPw) return err(res, 'Wrong password', 401);
    
    const compResult = db.exec('SELECT subproc_id, answer, approval FROM completions WHERE team_id = ?', [team.id]);
    const completions = compResult.length > 0 ? compResult[0].values : [];
    const compCols = compResult.length > 0 ? compResult[0].columns : [];
    
    const completed = {}, answers = {}, approvals = {};
    completions.forEach(cRow => {
      const c = {};
      compCols.forEach((col, i) => c[col] = cRow[i]);
      completed[c.subproc_id] = true;
      answers[c.subproc_id] = c.answer;
      approvals[c.subproc_id] = c.approval || 'none';
    });
    
    json(res, { ok: true, team: { id: team.id, idx: team.idx, name: team.name, color: team.color, text_color: team.text_color, points: team.points, completed, answers, approvals } });
  } catch(e) { err(res, e.message); }
}

function changeTeamPassword(res, teamId, body) {
  try {
    const { currentPassword, newPassword } = body;
    if (!currentPassword || !newPassword) return err(res, 'currentPassword and newPassword required');
    if (newPassword.length < 4) return err(res, 'New password must be at least 4 characters');
    
    const result = db.exec('SELECT * FROM teams WHERE id = ?', [teamId]);
    if (!result || result.length === 0) return err(res, 'Team not found', 404);
    
    const cols = result[0].columns;
    const row = result[0].values[0];
    const team = {};
    cols.forEach((col, i) => team[col] = row[i]);
    
    const storedPw = team.password || (FIXED_TEAMS.find(t => t.idx === team.idx) || {}).password;
    if (currentPassword !== storedPw) return err(res, 'Wrong current password', 401);
    
    db.run('UPDATE teams SET password = ? WHERE id = ?', [newPassword, teamId]);
    saveDB();
    json(res, { ok: true });
  } catch(e) { err(res, e.message); }
}

function adminChangePassword(res, body) {
  try {
    const { adminPassword, teamIdx, newPassword } = body;
    if (adminPassword !== ADMIN_PASSWORD) return err(res, 'Wrong admin password', 401);
    if (teamIdx === undefined || !newPassword) return err(res, 'teamIdx and newPassword required');
    if (newPassword.length < 4) return err(res, 'New password must be at least 4 characters');
    
    db.run('UPDATE teams SET password = ? WHERE idx = ?', [newPassword, teamIdx]);
    saveDB();
    json(res, { ok: true });
  } catch(e) { err(res, e.message); }
}

function completeTask(res, teamId, body) {
  try {
    const { subprocId, answer } = body;
    if (!subprocId) return err(res, 'subprocId required');
    
    db.run(`INSERT INTO completions (team_id, subproc_id, answer, approval) VALUES (?, ?, ?, 'none')
      ON CONFLICT(team_id, subproc_id) DO UPDATE SET answer = excluded.answer
      WHERE completions.approval != 'approved'`, [teamId, subprocId, answer || '']);
    
    const countResult = db.exec('SELECT COUNT(*) as c FROM completions WHERE team_id = ? AND approval = ?', [teamId, 'approved']);
    const approvedCount = countResult.length > 0 ? countResult[0].values[0][0] : 0;
    const points = approvedCount * 10;
    
    db.run('UPDATE teams SET points = ? WHERE id = ?', [points, teamId]);
    saveDB();
    json(res, { ok: true, points });
  } catch(e) { err(res, e.message); }
}

function approveTask(res, teamId, body) {
  try {
    const { subprocId, adminPassword } = body;
    if (!subprocId) return err(res, 'subprocId required');
    if (adminPassword !== ADMIN_PASSWORD && adminPassword !== APPROVER_PASSWORD) return err(res, 'Wrong password', 401);
    
    const checkResult = db.exec('SELECT id FROM completions WHERE team_id = ? AND subproc_id = ?', [teamId, subprocId]);
    if (!checkResult || checkResult.length === 0) return err(res, 'Task not completed yet');
    
    db.run('UPDATE completions SET approval = ?, approved_at = datetime(\'now\') WHERE team_id = ? AND subproc_id = ?', ['approved', teamId, subprocId]);
    
    const countResult = db.exec('SELECT COUNT(*) as c FROM completions WHERE team_id = ? AND approval = ?', [teamId, 'approved']);
    const approvedCount = countResult.length > 0 ? countResult[0].values[0][0] : 0;
    const points = approvedCount * 10;
    
    db.run('UPDATE teams SET points = ? WHERE id = ?', [points, teamId]);
    saveDB();
    json(res, { ok: true, approval: 'approved', points });
  } catch(e) { err(res, e.message); }
}

function implementTask(res, teamId, body) {
  try {
    const { subprocId, adminPassword } = body;
    if (!subprocId) return err(res, 'subprocId required');
    if (adminPassword !== ADMIN_PASSWORD && adminPassword !== APPROVER_PASSWORD) return err(res, 'Wrong password', 401);
    
    const checkResult = db.exec('SELECT id FROM completions WHERE team_id = ? AND subproc_id = ?', [teamId, subprocId]);
    if (!checkResult || checkResult.length === 0) return err(res, 'Task not completed yet');
    
    db.run('UPDATE completions SET approval = ?, approved_at = datetime(\'now\') WHERE team_id = ? AND subproc_id = ?', ['implemented', teamId, subprocId]);
    
    const countResult = db.exec('SELECT COUNT(*) as c FROM completions WHERE team_id = ? AND approval = ?', [teamId, 'approved']);
    const approvedCount = countResult.length > 0 ? countResult[0].values[0][0] : 0;
    const points = approvedCount * 10;
    
    db.run('UPDATE teams SET points = ? WHERE id = ?', [points, teamId]);
    saveDB();
    json(res, { ok: true, approval: 'implemented', points });
  } catch(e) { err(res, e.message); }
}

function getSuggestions(res, subprocId) {
  try {
    const result = db.exec('SELECT team_name, team_color, text, created_at FROM suggestions WHERE subproc_id = ? ORDER BY created_at ASC', [subprocId]);
    const suggestions = result.length > 0 ? result[0].values : [];
    const cols = result.length > 0 ? result[0].columns : [];
    
    const output = suggestions.map(row => {
      const obj = {};
      cols.forEach((col, i) => obj[col] = row[i]);
      return obj;
    });
    json(res, output);
  } catch(e) { err(res, e.message); }
}

function addSuggestion(res, body) {
  try {
    const { subprocId, teamId, text } = body;
    console.log('[addSuggestion] body:', JSON.stringify(body));
    if (subprocId === undefined || subprocId === null || !teamId || !text || !text.trim()) return err(res, 'subprocId, teamId and text required');
    if (text.trim().length < 5) return err(res, 'Suggestion too short (min 5 chars)');
    
    const teamResult = db.exec('SELECT * FROM teams WHERE id = ?', [teamId]);
    if (!teamResult || teamResult.length === 0) return err(res, 'Team not found (id=' + teamId + ')', 404);
    
    const cols = teamResult[0].columns;
    const row = teamResult[0].values[0];
    const team = {};
    cols.forEach((col, i) => team[col] = row[i]);
    
    db.run('INSERT INTO suggestions (subproc_id, team_id, team_name, team_color, text) VALUES (?, ?, ?, ?, ?)', [subprocId, teamId, team.name, team.color, text.trim()]);
    saveDB();
    json(res, { ok: true });
  } catch(e) { err(res, e.message); }
}

function resetGame(res, body) {
  try {
    if (body.password !== ADMIN_PASSWORD) return err(res, 'Wrong admin password', 401);
    db.run('DELETE FROM completions');
    db.run('UPDATE teams SET points = 0');
    saveDB();
    json(res, { ok: true });
  } catch(e) { err(res, e.message); }
}

function resetSuggestions(res, body) {
  try {
    if (body.password !== ADMIN_PASSWORD) return err(res, 'Wrong admin password', 401);
    db.run('DELETE FROM suggestions');
    saveDB();
    json(res, { ok: true });
  } catch(e) { err(res, e.message); }
}

function exportCSV(res) {
  try {
    const result = db.exec('SELECT * FROM teams ORDER BY idx');
    const teams = result.length > 0 ? result[0].values : [];
    const cols = result.length > 0 ? result[0].columns : [];
    
    const rows = ['Team,Points,Completed Tasks,Total Tasks'];
    
    teams.forEach(row => {
      const team = {};
      cols.forEach((col, i) => team[col] = row[i]);
      
      const doneResult = db.exec('SELECT COUNT(*) as c FROM completions WHERE team_id = ?', [team.id]);
      const done = doneResult.length > 0 ? doneResult[0].values[0][0] : 0;
      
      rows.push(`"${team.name}",${team.points},${done},73`);
    });
    
    rows.push('');
    rows.push('Team,SubProcess ID,Answer,Completed At');
    
    teams.forEach(row => {
      const team = {};
      cols.forEach((col, i) => team[col] = row[i]);
      
      const compResult = db.exec('SELECT * FROM completions WHERE team_id = ? ORDER BY subproc_id', [team.id]);
      const completions = compResult.length > 0 ? compResult[0].values : [];
      const compCols = compResult.length > 0 ? compResult[0].columns : [];
      
      completions.forEach(cRow => {
        const c = {};
        compCols.forEach((col, i) => c[col] = cRow[i]);
        rows.push(`"${team.name}",${c.subproc_id},"${(c.answer||'').replace(/"/g,'""')}","${c.completed_at}"`);
      });
    });
    
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="process-eiffel-results.csv"', 'Access-Control-Allow-Origin': '*' });
    res.end(rows.join('\r\n'));
  } catch(e) { err(res, e.message); }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;
  const m = req.method;

  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (m === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  if (p.startsWith('/api/')) {
    let body = {};
    if (m === 'POST') { try { body = await readBody(req); } catch { return err(res, 'Invalid JSON'); } }

    if (p === '/api/teams' && m === 'GET') return getTeams(res);
    if (p === '/api/login' && m === 'POST') return loginTeam(res, body);
    if (p === '/api/reset' && m === 'POST') return resetGame(res, body);
    if (p === '/api/reset/suggestions' && m === 'POST') return resetSuggestions(res, body);
    if (p === '/api/export' && m === 'GET') return exportCSV(res);
    if (p === '/api/admin/password' && m === 'POST') return adminChangePassword(res, body);

    const suggestionsGetMatch = p.match(/^\/api\/suggestions\/(\d+)$/);
    if (suggestionsGetMatch && m === 'GET') return getSuggestions(res, parseInt(suggestionsGetMatch[1]));
    if (p === '/api/suggestions' && m === 'POST') return addSuggestion(res, body);

    const completeMatch = p.match(/^\/api\/teams\/(\d+)\/complete$/);
    if (completeMatch && m === 'POST') return completeTask(res, parseInt(completeMatch[1]), body);

    const approveMatch = p.match(/^\/api\/teams\/(\d+)\/approve$/);
    if (approveMatch && m === 'POST') return approveTask(res, parseInt(approveMatch[1]), body);

    const implementMatch = p.match(/^\/api\/teams\/(\d+)\/implement$/);
    if (implementMatch && m === 'POST') return implementTask(res, parseInt(implementMatch[1]), body);

    const pwMatch = p.match(/^\/api\/teams\/(\d+)\/password$/);
    if (pwMatch && m === 'POST') return changeTeamPassword(res, parseInt(pwMatch[1]), body);

    if (p === '/api/restore-db' && m === 'POST') {
      if (body.secret !== 'restore-eiffel-2026') return err(res, 'forbidden', 403);
      if (!body.data) return err(res, 'data required');
      try {
        const buffer = Buffer.from(body.data, 'base64');
        db = new (require('sql.js')).Database(new Uint8Array(buffer));
        saveDB();
        json(res, { ok: true, msg: 'DB restored' });
      } catch(e) { err(res, e.message); }
      return;
    }

    res.writeHead(404); res.end('API not found');
    return;
  }

  let filePath = path.join(PUBLIC, p === '/' ? 'index.html' : p);
  if (!filePath.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
  serveFile(res, filePath);
});

function tryListen(port) {
  server.listen({ port, host: '0.0.0.0' }, () => {
    const ifaces = require('os').networkInterfaces();
    const ips = Object.values(ifaces).flat().filter(i => i.family === 'IPv4' && !i.internal).map(i => i.address);
    console.log(`\nProcess Eiffel Tower Challenge - Server started on port ${port}!\n`);
    console.log(`   Local:   http://localhost:${port}`);
    ips.forEach(ip => console.log(`   Network: http://${ip}:${port}`));
    console.log(`\n   Share the Network link with the other teams!`);
    console.log(`   To stop: close this window\n`);
  });
}

server.on('error', e => {
  if (e.code === 'EADDRINUSE') {
    const next = (server.address() ? server.address().port : PORT) + 1;
    console.log(`Port ${PORT} busy, trying ${next}...`);
    server.close(() => tryListen(next));
  } else throw e;
});

process.on('SIGINT',  () => { process.exit(0); });
process.on('SIGTERM', () => { process.exit(0); });
process.on('uncaughtException', e => console.error('Error:', e.message));

initDB().then(() => tryListen(PORT));
