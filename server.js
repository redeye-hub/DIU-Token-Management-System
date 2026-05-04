const http = require('http');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');

// ─── Open SQLite database ─────────────────────────────────────────────
const db = new sqlite3.Database(path.join(__dirname, 'tokens.db'), (err) => {
  if (err) console.error('❌ Could not open database:', err.message);
  else console.log('✅ Connected to SQLite database: tokens.db');
});

// ─── Create tables and reset on every start ──────────────────────────
db.serialize(() => {
  // Create tokens table if it doesn't exist
  db.run(`
    CREATE TABLE IF NOT EXISTS tokens (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      studentId   TEXT    NOT NULL,
      tokenNumber INTEGER NOT NULL,
      done        INTEGER NOT NULL DEFAULT 0,
      assignedTo  INTEGER DEFAULT NULL
    )
  `, (err) => {
    if (err) { console.error('❌ Table error:', err.message); return; }
    console.log('✅ Tokens table ready');
  });

  // Clear all tokens on every restart so token numbers start from 1
  db.run(`DELETE FROM tokens`, (err) => {
    if (err) console.error('❌ Reset error:', err.message);
    else console.log('🔄 Tokens reset — starting fresh from token 1');
  });

  // Reset the auto-increment counter too
  db.run(`DELETE FROM sqlite_sequence WHERE name='tokens'`, () => {});
});

// ─── Helper: get next token number ───────────────────────────────────
function getNextTokenNumber(callback) {
  db.get(`SELECT MAX(tokenNumber) as maxToken FROM tokens`, (err, row) => {
    callback(row?.maxToken ? row.maxToken + 1 : 1);
  });
}

// ─── Helper: parse JSON body ──────────────────────────────────────────
function parseBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try { resolve(JSON.parse(body)); } catch { resolve({}); }
    });
  });
}

// ─── Helper: send JSON ────────────────────────────────────────────────
function sendJSON(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(JSON.stringify(data));
}

// ─── Helper: send OK ──────────────────────────────────────────────────
function sendOK(res) {
  res.writeHead(200, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end();
}

// ─── Track which counter requested what (for sequential assignment) ──
let counterRequestCount = 0;

// ─── HTTP Server ──────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const url = req.url;
  const method = req.method;

  if (method === 'OPTIONS') { sendOK(res); return; }

  // ── GET /api/tokens/student/:studentId ────────────────────────────
  if (method === 'GET' && url.startsWith('/api/tokens/student/')) {
    const studentId = decodeURIComponent(url.split('/api/tokens/student/')[1]);

    db.get(`SELECT * FROM tokens WHERE studentId = ? AND done = 0`, [studentId], (err, row) => {
      if (row) {
        console.log(`🔍 Existing token: Student=${studentId}, Token=${row.tokenNumber}`);
        sendJSON(res, 200, { ...row, done: row.done === 1 });
      } else {
        getNextTokenNumber((tokenNumber) => {
          db.run(
            `INSERT INTO tokens (studentId, tokenNumber, done) VALUES (?, ?, 0)`,
            [studentId, tokenNumber],
            function (err) {
              if (err) {
                sendJSON(res, 500, { message: 'Error creating token' });
              } else {
                console.log(`✅ New token: Student=${studentId}, Token=${tokenNumber}`);
                sendJSON(res, 200, { id: this.lastID, studentId, tokenNumber, done: false });
              }
            }
          );
        });
      }
    });
    return;
  }

  // ── GET /api/tokens/next ──────────────────────────────────────────
  // Each call gets the next DIFFERENT pending token (for 5 counters)
  if (method === 'GET' && url === '/api/tokens/next') {
    counterRequestCount++;
    const offset = (counterRequestCount - 1) % 5; // 0,1,2,3,4 for 5 counters

    db.get(
      `SELECT * FROM tokens WHERE done = 0 ORDER BY tokenNumber ASC LIMIT 1 OFFSET ?`,
      [offset],
      (err, row) => {
        if (row) {
          console.log(`➡️  Counter ${offset + 1}: Student=${row.studentId}, Token=${row.tokenNumber}`);
          sendJSON(res, 200, { ...row, done: row.done === 1 });
        } else {
          // Try without offset (fewer tokens than counters)
          db.get(
            `SELECT * FROM tokens WHERE done = 0 ORDER BY tokenNumber ASC LIMIT 1`,
            (err2, row2) => {
              if (row2) {
                sendJSON(res, 200, { ...row2, done: row2.done === 1 });
              } else {
                console.log(`⚠️  No pending tokens for counter ${offset + 1}`);
                sendJSON(res, 404, { message: 'No pending tokens' });
              }
            }
          );
        }
      }
    );
    return;
  }

  // ── DELETE /api/tokens/done/:studentId ────────────────────────────
  if (method === 'DELETE' && url.startsWith('/api/tokens/done/')) {
    const studentId = decodeURIComponent(url.split('/api/tokens/done/')[1]);

    db.run(
      `UPDATE tokens SET done = 1 WHERE studentId = ? AND done = 0`,
      [studentId],
      function (err) {
        if (this.changes > 0) {
          console.log(`✔️  Done: Student=${studentId}`);
          counterRequestCount = 0; // reset counter assignments
          sendOK(res);
        } else {
          sendJSON(res, 404, { message: 'Token not found' });
        }
      }
    );
    return;
  }

  sendJSON(res, 404, { message: 'Route not found' });
});

server.listen(8080, () => {
  console.log('');
  console.log('🚀 Token Management Backend is RUNNING!');
  console.log('📡 Listening at: http://localhost:8080');
  console.log('💾 Database file: tokens.db');
  console.log('');
  console.log('Endpoints:');
  console.log('  GET    /api/tokens/student/:studentId');
  console.log('  GET    /api/tokens/next');
  console.log('  DELETE /api/tokens/done/:studentId');
  console.log('');
  console.log('Waiting for requests...');
});
