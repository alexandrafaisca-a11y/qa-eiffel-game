const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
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

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgresql://localhost/eiffel'
});

async function initDB() {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS game (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        created_at TEXT DEFAULT (now())
      );
      CREATE TABLE IF NOT EXISTS teams (
        id SERIAL PRIMARY KEY,
        idx INTEGER NOT NULL UNIQUE,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        text_color TEXT NOT NULL,
        points INTEGER DEFAULT 0,
        password TEXT
      );
      CREATE TABLE IF NOT EXISTS completions (
        id SERIAL PRIMARY KEY,
        team_id INTEGER NOT NULL REFERENCES teams(id),
        subproc_id INTEGER NOT NULL,
        answer TEXT,
        approval TEXT DEFAULT 'none',
        completed_at TIMESTAMP DEFAULT now(),
        approved_at TIMESTAMP,
        UNIQUE(team_id, subproc_id)
      );
      CREATE TABLE IF NOT EXISTS suggestions (
        id SERIAL PRIMARY KEY,
        subproc_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL REFERENCES teams(id),
        team_name TEXT NOT NULL,
        team_color TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT now()
      );
    `);

    const gameRow = await client.query('SELECT id FROM game WHERE id = 1');
    if (gameRow.rows.length === 0) {
      await client.query('INSERT INTO game (id) VALUES (1)');
    }

    for (const t of FIXED_TEAMS) {
      const existing = await client.query('SELECT id FROM teams WHERE idx = $1', [t.idx]);
      if (existing.rows.length === 0) {
        await client.query('INSERT INTO teams (idx, name, color, text_color, password) VALUES ($1, $2, $3, $4, $5)',
          [t.idx, t.name, t.color, t.textColor, t.password]);
      } else {
        await client.query('UPDATE teams SET name = $1, color = $2, text_color = $3, password = COALESCE(NULLIF(password, \'\'), $4) WHERE idx = $5',
          [t.name, t.color, t.textColor, t.password, t.idx]);
      }
    }
  } finally {
    client.release();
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

async function getTeams(res) {
  try {
    const teamsResult = await pool.query('SELECT * FROM teams ORDER BY idx');
    const result = [];
    
    for (const t of teamsResult.rows) {
      const compsResult = await pool.query('SELECT subproc_id, answer, approval FROM completions WHERE team_id = $1', [t.id]);
      const completed = {}, answers = {}, approvals = {};
      compsResult.rows.forEach(c => {
        completed[c.subproc_id] = true;
        answers[c.subproc_id] = c.answer;
        approvals[c.subproc_id] = c.approval || 'none';
      });
      result.push({ id: t.id, idx: t.idx, name: t.name, color: t.color, text_color: t.text_color, points: t.points, completed, answers, approvals });
    }
    json(res, result);
  } catch(e) { err(res, e.message); }
}

async function loginTeam(res, body) {
  try {
    const { idx, password } = body;
    if (idx === undefined || !password) return err(res, 'idx and password required', 400);
    
    const teamResult = await pool.query('SELECT * FROM teams WHERE idx = $1', [idx]);
    if (teamResult.rows.length === 0) return err(res, 'Team not found', 404);
    
    const team = teamResult.rows[0];
    const currentPw = team.password || (FIXED_TEAMS.find(t => t.idx === idx) || {}).password;
    if (password !== currentPw) return err(res, 'Wrong password', 401);
    
    const compsResult = await pool.query('SELECT subproc_id, answer, approval FROM completions WHERE team_id = $1', [team.id]);
    const completed = {}, answers = {}, approvals = {};
    compsResult.rows.forEach(c => {
      completed[c.subproc_id] = true;
      answers[c.subproc_id] = c.answer;
      approvals[c.subproc_id] = c.approval || 'none';
    });
    
    json(res, { ok: true, team: { id: team.id, idx: team.idx, name: team.name, color: team.color, text_color: team.text_color, points: team.points, completed, answers, approvals } });
  } catch(e) { err(res, e.message); }
}

async function changeTeamPassword(res, teamId, body) {
  try {
    const { currentPassword, newPassword } = body;
    if (!currentPassword || !newPassword) return err(res, 'currentPassword and newPassword required');
    if (newPassword.length < 4) return err(res, 'New password must be at least 4 characters');
    
    const teamResult = await pool.query('SELECT * FROM teams WHERE id = $1', [teamId]);
    if (teamResult.rows.length === 0) return err(res, 'Team not found', 404);
    
    const team = teamResult.rows[0];
    const storedPw = team.password || (FIXED_TEAMS.find(t => t.idx === team.idx) || {}).password;
    if (currentPassword !== storedPw) return err(res, 'Wrong current password', 401);
    
    await pool.query('UPDATE teams SET password = $1 WHERE id = $2', [newPassword, teamId]);
    json(res, { ok: true });
  } catch(e) { err(res, e.message); }
}

async function adminChangePassword(res, body) {
  try {
    const { adminPassword, teamIdx, newPassword } = body;
    if (adminPassword !== ADMIN_PASSWORD) return err(res, 'Wrong admin password', 401);
    if (teamIdx === undefined || !newPassword) return err(res, 'teamIdx and newPassword required');
    if (newPassword.length < 4) return err(res, 'New password must be at least 4 characters');
    
    await pool.query('UPDATE teams SET password = $1 WHERE idx = $2', [newPassword, teamIdx]);
    json(res, { ok: true });
  } catch(e) { err(res, e.message); }
}

async function completeTask(res, teamId, body) {
  try {
    const { subprocId, answer } = body;
    if (!subprocId) return err(res, 'subprocId required');
    
    await pool.query(`
      INSERT INTO completions (team_id, subproc_id, answer, approval) 
      VALUES ($1, $2, $3, 'none')
      ON CONFLICT(team_id, subproc_id) DO UPDATE SET answer = excluded.answer
      WHERE completions.approval != 'approved'
    `, [teamId, subprocId, answer || '']);
    
    const countResult = await pool.query('SELECT COUNT(*) as c FROM completions WHERE team_id = $1 AND approval = $2', [teamId, 'approved']);
    const approvedCount = parseInt(countResult.rows[0].c);
    const points = approvedCount * 10;
    
    await pool.query('UPDATE teams SET points = $1 WHERE id = $2', [points, teamId]);
    json(res, { ok: true, points });
  } catch(e) { err(res, e.message); }
}

async function approveTask(res, teamId, body) {
  try {
    const { subprocId, adminPassword } = body;
    if (!subprocId) return err(res, 'subprocId required');
    if (adminPassword !== ADMIN_PASSWORD && adminPassword !== APPROVER_PASSWORD) return err(res, 'Wrong password', 401);
    
    const checkResult = await pool.query('SELECT id FROM completions WHERE team_id = $1 AND subproc_id = $2', [teamId, subprocId]);
    if (checkResult.rows.length === 0) return err(res, 'Task not completed yet');
    
    await pool.query('UPDATE completions SET approval = $1, approved_at = now() WHERE team_id = $2 AND subproc_id = $3', ['approved', teamId, subprocId]);
    
    const countResult = await pool.query('SELECT COUNT(*) as c FROM completions WHERE team_id = $1 AND approval = $2', [teamId, 'approved']);
    const approvedCount = parseInt(countResult.rows[0].c);
    const points = approvedCount * 10;
    
    await pool.query('UPDATE teams SET points = $1 WHERE id = $2', [points, teamId]);
    json(res, { ok: true, approval: 'approved', points });
  } catch(e) { err(res, e.message); }
}

async function implementTask(res, teamId, body) {
  try {
    const { subprocId, adminPassword } = body;
    if (!subprocId) return err(res, 'subprocId required');
    if (adminPassword !== ADMIN_PASSWORD && adminPassword !== APPROVER_PASSWORD) return err(res, 'Wrong password', 401);
    
    const checkResult = await pool.query('SELECT id FROM completions WHERE team_id = $1 AND subproc_id = $2', [teamId, subprocId]);
    if (checkResult.rows.length === 0) return err(res, 'Task not completed yet');
    
    await pool.query('UPDATE completions SET approval = $1, approved_at = now() WHERE team_id = $2 AND subproc_id = $3', ['implemented', teamId, subprocId]);
    
    const countResult = await pool.query('SELECT COUNT(*) as c FROM completions WHERE team_id = $1 AND approval = $2', [teamId, 'approved']);
    const approvedCount = parseInt(countResult.rows[0].c);
    const points = approvedCount * 10;
    
    await pool.query('UPDATE teams SET points = $1 WHERE id = $2', [points, teamId]);
    json(res, { ok: true, approval: 'implemented', points });
  } catch(e) { err(res, e.message); }
}

async function getSuggestions(res, subprocId) {
  try {
    const result = await pool.query('SELECT team_name, team_color, text, created_at FROM suggestions WHERE subproc_id = $1 ORDER BY created_at ASC', [subprocId]);
    json(res, result.rows);
  } catch(e) { err(res, e.message); }
}

async function addSuggestion(res, body) {
  try {
    const { subprocId, teamId, text } = body;
    console.log('[addSuggestion] body:', JSON.stringify(body));
    if (subprocId === undefined || subprocId === null || !teamId || !text || !text.trim()) return err(res, 'subprocId, teamId and text required');
    if (text.trim().length < 5) return err(res, 'Suggestion too short (min 5 chars)');
    
    const teamResult = await pool.query('SELECT * FROM teams WHERE id = $1', [teamId]);
    if (teamResult.rows.length === 0) return err(res, 'Team not found (id=' + teamId + ')', 404);
    
    const team = teamResult.rows[0];
    await pool.query('INSERT INTO suggestions (subproc_id, team_id, team_name, team_color, text) VALUES ($1, $2, $3, $4, $5)', [subprocId, teamId, team.name, team.color, text.trim()]);
    json(res, { ok: true });
  } catch(e) { err(res, e.message); }
}

async function resetGame(res, body) {
  try {
    if (body.password !== ADMIN_PASSWORD) return err(res, 'Wrong admin password', 401);
    await pool.query('DELETE FROM completions');
    await pool.query('UPDATE teams SET points = 0');
    json(res, { ok: true });
  } catch(e) { err(res, e.message); }
}

async function resetSuggestions(res, body) {
  try {
    if (body.password !== ADMIN_PASSWORD) return err(res, 'Wrong admin password', 401);
    await pool.query('DELETE FROM suggestions');
    json(res, { ok: true });
  } catch(e) { err(res, e.message); }
}

async function exportCSV(res) {
  try {
    const teamsResult = await pool.query('SELECT * FROM teams ORDER BY idx');
    const rows = ['Team,Points,Completed Tasks,Total Tasks'];
    
    for (const t of teamsResult.rows) {
      const doneResult = await pool.query('SELECT COUNT(*) as c FROM completions WHERE team_id = $1', [t.id]);
      const done = parseInt(doneResult.rows[0].c);
      rows.push(`"${t.name}",${t.points},${done},73`);
    }
    
    rows.push('');
    rows.push('Team,SubProcess ID,Answer,Completed At');
    
    for (const t of teamsResult.rows) {
      const compsResult = await pool.query('SELECT * FROM completions WHERE team_id = $1 ORDER BY subproc_id', [t.id]);
      compsResult.rows.forEach(c => {
        rows.push(`"${t.name}",${c.subproc_id},"${(c.answer||'').replace(/"/g,'""')}","${c.completed_at}"`);
      });
    }
    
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

    if (p === '/api/teams' && m === 'GET') return await getTeams(res);
    if (p === '/api/login' && m === 'POST') return await loginTeam(res, body);
    if (p === '/api/reset' && m === 'POST') return await resetGame(res, body);
    if (p === '/api/reset/suggestions' && m === 'POST') return await resetSuggestions(res, body);
    if (p === '/api/export' && m === 'GET') return await exportCSV(res);
    if (p === '/api/admin/password' && m === 'POST') return await adminChangePassword(res, body);

    const suggestionsGetMatch = p.match(/^\/api\/suggestions\/(\d+)$/);
    if (suggestionsGetMatch && m === 'GET') return await getSuggestions(res, parseInt(suggestionsGetMatch[1]));
    if (p === '/api/suggestions' && m === 'POST') return await addSuggestion(res, body);

    const completeMatch = p.match(/^\/api\/teams\/(\d+)\/complete$/);
    if (completeMatch && m === 'POST') return await completeTask(res, parseInt(completeMatch[1]), body);

    const approveMatch = p.match(/^\/api\/teams\/(\d+)\/approve$/);
    if (approveMatch && m === 'POST') return await approveTask(res, parseInt(approveMatch[1]), body);

    const implementMatch = p.match(/^\/api\/teams\/(\d+)\/implement$/);
    if (implementMatch && m === 'POST') return await implementTask(res, parseInt(implementMatch[1]), body);

    const pwMatch = p.match(/^\/api\/teams\/(\d+)\/password$/);
    if (pwMatch && m === 'POST') return await changeTeamPassword(res, parseInt(pwMatch[1]), body);

    if (p === '/api/restore-db' && m === 'POST') {
      if (body.secret !== 'restore-eiffel-2026') return err(res, 'forbidden', 403);
      if (!body.data) return err(res, 'data required');
      
      try {
        const initSqlJs = require('sql.js');
        const SQL = await initSqlJs();
        const buffer = Buffer.from(body.data, 'base64');
        const sqliteDb = new SQL.Database(new Uint8Array(buffer));
        
        const teamsRes = sqliteDb.exec('SELECT idx, name, color, text_color, points, password FROM teams');
        const compsRes = sqliteDb.exec('SELECT team_id, subproc_id, answer, approval FROM completions');
        
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          
          if (teamsRes.length > 0) {
            for (const row of teamsRes[0].values) {
              const [idx, name, color, text_color, points, password] = row;
              await client.query('UPDATE teams SET points = $1, password = $2 WHERE idx = $3', [points, password, idx]);
            }
          }
          
          if (compsRes.length > 0) {
            for (const row of compsRes[0].values) {
              const [team_id, subproc_id, answer, approval] = row;
              const teamRes = await client.query('SELECT id FROM teams WHERE idx = $1', [team_id]);
              if (teamRes.rows.length > 0) {
                const realId = teamRes.rows[0].id;
                await client.query(`
                  INSERT INTO completions (team_id, subproc_id, answer, approval) 
                  VALUES ($1, $2, $3, $4)
                  ON CONFLICT(team_id, subproc_id) DO UPDATE SET answer = excluded.answer, approval = excluded.approval
                `, [realId, subproc_id, answer, approval]);
              }
            }
          }
          
          await client.query('COMMIT');
        } catch(e) {
          await client.query('ROLLBACK');
          throw e;
        } finally {
          client.release();
        }
        
        json(res, { ok: true, msg: 'DB restored from SQLite' });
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

process.on('SIGINT',  () => { pool.end(); process.exit(0); });
process.on('SIGTERM', () => { pool.end(); process.exit(0); });
process.on('uncaughtException', e => console.error('Error:', e.message, e.stack));

console.log('DATABASE_URL:', process.env.DATABASE_URL ? 'SET' : 'NOT SET');
initDB().then(() => tryListen(PORT)).catch(e => console.error('initDB failed:', e.message, e.stack));
