/* ============================================================
   QUESTION RACE — Online Multiplayer Server (v2)
   Node.js + ws (WebSockets). Authoritative game logic.

   Flow: lobby -> draft (random team draw) -> answer -> judge
         (per-player voting, sequential per team) -> roundEnd -> end
   - Each team gets its OWN question each round (rarely the same).
   - No timer: answering ends when all connected players submitted.
   - Judging: each opposing player votes 2..5; team score += SUM of votes.
   - Host sets number of rounds (5..15) and advances every step.
   ============================================================ */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const QUESTIONS = require('./questions.js');

const PORT = process.env.PORT || 3000;
const MIN_PLAYERS = 4;
const MAX_PLAYERS = 10;
const MIN_ROUNDS = 5;
const MAX_ROUNDS = 15;
const DEFAULT_ROUNDS = 7;
const SAME_QUESTION_CHANCE = 0.08; // ~8% of rounds both teams MAY share a question

// ---------- Static client ----------
const CLIENT_HTML = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url.startsWith('/?')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(CLIENT_HTML);
  } else if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  } else {
    res.writeHead(404); res.end('Not found');
  }
});
const wss = new WebSocketServer({ server });

// ---------- Rooms ----------
const rooms = new Map();

function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do { code = ''; for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)]; }
  while (rooms.has(code));
  return code;
}
function genId() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); }

function send(ws, type, payload) { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type, ...payload })); }

// ---------- Helpers ----------
function teamSize(room, team) { return [...room.players.values()].filter(p => p.team === team).length; }
function teamPlayers(room, team) { return [...room.players.values()].filter(p => p.team === team); }
function connectedPlayers(room) { return [...room.players.values()].filter(p => p.connected); }

function pickTwoQuestions(room) {
  // pick a question index for each team; usually different, rarely the same
  const pool = QUESTIONS.length;
  const used = room.questionsUsed;
  function pickFresh(exclude) {
    let qi, guard = 0;
    do {
      qi = Math.floor(Math.random() * pool); guard++;
    } while ((used.has(qi) || qi === exclude) && used.size < pool && guard < 800);
    return qi;
  }
  const sameAllowed = Math.random() < SAME_QUESTION_CHANCE;
  const qiA = pickFresh(undefined);
  let qiB;
  if (sameAllowed) {
    qiB = qiA; // exceptionally, both teams share the same question this round
  } else {
    qiB = pickFresh(qiA);
  }
  used.add(qiA); used.add(qiB);
  return { qiA, qiB };
}

function buildQuestion(template, targetName) {
  return template.replace(/X/g, targetName);
}

// ---------- Public state ----------
function roomStateFor(room, viewerId) {
  const playersArr = [...room.players.values()].map(p => ({
    id: p.id, name: p.name, team: p.team, connected: p.connected,
    score: p.score, isHost: p.id === room.hostId
  }));
  const viewer = room.players.get(viewerId);
  const base = {
    code: room.code, phase: room.phase,
    round: room.round, totalRounds: room.rounds,
    minPlayers: MIN_PLAYERS, maxPlayers: MAX_PLAYERS,
    minRounds: MIN_ROUNDS, maxRounds: MAX_ROUNDS,
    hostId: room.hostId, players: playersArr, you: viewerId,
  };
  base.scoreA = teamPlayers(room, 'A').reduce((s, p) => s + p.score, 0);
  base.scoreB = teamPlayers(room, 'B').reduce((s, p) => s + p.score, 0);

  if (room.phase === 'draft' && room.draft) {
    base.draftOrder = room.draft.order;       // [{id,name,team}] in reveal order
    base.draftDone = room.draft.done;
  }

  if (room.phase === 'answer' && room.current) {
    const myTeam = viewer ? viewer.team : null;
    base.question = myTeam === 'A' ? room.current.qA : (myTeam === 'B' ? room.current.qB : null);
    base.target = myTeam === 'A' ? room.current.targetA : (myTeam === 'B' ? room.current.targetB : null);
    const myAns = room.current.answers[viewerId];
    base.youReady = myAns ? !!myAns.ready : false;
    base.youValue = myAns ? myAns.value : '';
    // submission status for MY team (who still needs to answer)
    const myTeamPlayers = teamPlayers(room, myTeam).filter(p => p.connected);
    base.teamTotal = myTeamPlayers.length;
    base.teamDone = myTeamPlayers.filter(p => room.current.answers[p.id] && room.current.answers[p.id].ready).length;
    const missing = myTeamPlayers.filter(p => !(room.current.answers[p.id] && room.current.answers[p.id].ready));
    base.missingNames = missing.map(p => p.name);
    base.lastMissingName = missing.length === 1 ? missing[0].name : null;
    // overall progress for the HUD (both teams combined)
    const allConn = connectedPlayers(room);
    base.allTotal = allConn.length;
    base.allDone = allConn.filter(p => room.current.answers[p.id] && room.current.answers[p.id].ready).length;
    base.allMissing = allConn.filter(p => !(room.current.answers[p.id] && room.current.answers[p.id].ready)).map(p => p.name);
  }

  if ((room.phase === 'judge' || room.phase === 'roundEnd') && room.current) {
    base.judging = room.current.judging; // 'A' or 'B' (whose answers are shown), null at roundEnd
    base.judgedA = room.current.judgedA;
    base.judgedB = room.current.judgedB;
    base.qA = room.current.qA; base.qB = room.current.qB;
    base.targetA = room.current.targetA; base.targetB = room.current.targetB;
    base.answersA = collectTeamAnswers(room, 'A');
    base.answersB = collectTeamAnswers(room, 'B');
    // votes are public (everyone sees who voted what count)
    base.votesA = publicVotes(room, 'A');
    base.votesB = publicVotes(room, 'B');
    base.awardA = sumVotes(room, 'A');
    base.awardB = sumVotes(room, 'B');
    // for current judging step, am I an eligible voter and have I voted?
    if (room.phase === 'judge' && room.current.judging) {
      const judging = room.current.judging;             // team being judged
      const iAmOpponent = viewer && viewer.team && viewer.team !== judging;
      base.youAreVoter = !!iAmOpponent;
      const vmap = judging === 'A' ? room.current.votesForA : room.current.votesForB;
      const myVote = viewer ? vmap[viewerId] : undefined;
      base.youVoted = myVote !== undefined;
      base.youMatchers = myVote ? myVote.matchers : [];
      // voting progress: how many opponents have voted
      const opponents = teamPlayers(room, judging === 'A' ? 'B' : 'A').filter(p => p.connected);
      base.voteTotal = opponents.length;
      base.voteDone = opponents.filter(p => vmap[p.id] !== undefined).length;
      base.voteMissing = opponents.filter(p => vmap[p.id] === undefined).map(p => p.name);
      base.voteLastMissing = base.voteMissing.length === 1 ? base.voteMissing[0] : null;
    }
  }

  if (room.phase === 'end') {
    base.finalPlayers = playersArr.slice().sort((a, b) => b.score - a.score);
    let mvp = null;
    for (const p of playersArr) if (!mvp || p.score > mvp.score) mvp = p;
    base.mvp = mvp;
    base.winner = base.scoreA > base.scoreB ? 'A' : (base.scoreB > base.scoreA ? 'B' : 'tie');
  }
  return base;
}

function collectTeamAnswers(room, team) {
  if (!room.current) return [];
  return teamPlayers(room, team).map(p => {
    const a = room.current.answers[p.id];
    return { id: p.id, name: p.name, value: (a && a.value && a.value.trim()) ? a.value.trim() : '—' };
  });
}
// votes given TO `team` (by the opponents): list of {voterId, voterName, voterTeam, count, matchers:[names]}
function publicVotes(room, team) {
  if (!room.current) return [];
  const vmap = team === 'A' ? room.current.votesForA : room.current.votesForB;
  const opp = team === 'A' ? 'B' : 'A';
  // map matched player ids -> names within the judged team
  const nameById = {};
  for (const p of teamPlayers(room, team)) nameById[p.id] = p.name;
  return teamPlayers(room, opp).map(p => {
    const v = vmap[p.id];
    return {
      voterId: p.id, voterName: p.name, voterTeam: opp,
      count: v ? v.matchers.length : null,
      matchers: v ? v.matchers.map(id => nameById[id] || '?') : []
    };
  });
}
// team round points = sum over voters of how many they marked as matching
function sumVotes(room, team) {
  if (!room.current) return 0;
  const vmap = team === 'A' ? room.current.votesForA : room.current.votesForB;
  return Object.values(vmap).reduce((s, v) => s + (v ? v.matchers.length : 0), 0);
}

function pushState(room) {
  for (const p of room.players.values()) send(p.ws, 'state', { state: roomStateFor(room, p.id) });
}

// ---------- Game flow ----------
function startDraft(room) {
  // randomly assign all players to two balanced teams
  const ids = [...room.players.values()].map(p => p.id);
  // shuffle
  for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
  // alternate assignment for balance
  const order = [];
  ids.forEach((id, idx) => {
    const team = idx % 2 === 0 ? 'A' : 'B';
    const p = room.players.get(id);
    p.team = team;
    order.push({ id: p.id, name: p.name, team });
  });
  room.phase = 'draft';
  room.draft = { order, done: false };
  pushState(room);
}

function startRound(room) {
  const { qiA, qiB } = pickTwoQuestions(room);
  const tmplA = QUESTIONS[qiA], tmplB = QUESTIONS[qiB];
  const aPlayers = teamPlayers(room, 'A'), bPlayers = teamPlayers(room, 'B');
  const targetA = bPlayers.length ? bPlayers[Math.floor(Math.random() * bPlayers.length)].name : 'jemandem';
  const targetB = aPlayers.length ? aPlayers[Math.floor(Math.random() * aPlayers.length)].name : 'jemandem';

  room.phase = 'answer';
  room.current = {
    qiA, qiB,
    qA: buildQuestion(tmplA, targetA),
    qB: buildQuestion(tmplB, targetB),
    targetA, targetB,
    answers: {},
    judging: null, judgedA: false, judgedB: false,
    votesForA: {}, votesForB: {}, // playerId -> points
  };
  for (const p of room.players.values()) {
    room.current.answers[p.id] = { name: p.name, team: p.team, value: '', ready: false };
  }
  pushState(room);
}

function maybeAllAnswered(room) {
  if (!room.current || room.phase !== 'answer') return;
  const conn = connectedPlayers(room);
  const allReady = conn.length > 0 && conn.every(p => {
    const a = room.current.answers[p.id]; return a && a.ready;
  });
  if (allReady) {
    room.phase = 'judge';
    room.current.judging = 'A'; // judge Team A's answers first (Team B votes)
    pushState(room);
  }
}

function maybeAllVoted(room) {
  if (!room.current || room.phase !== 'judge') return;
  const judging = room.current.judging;
  const vmap = judging === 'A' ? room.current.votesForA : room.current.votesForB;
  const opponents = teamPlayers(room, judging === 'A' ? 'B' : 'A').filter(p => p.connected);
  const allVoted = opponents.length > 0 && opponents.every(p => vmap[p.id] !== undefined);
  if (!allVoted) return;

  // Each voter marked a set of players that matched. Each marked player gets +1 per voter.
  // => a player's individual score = how many opponents thought they matched (MVP credit),
  //    and the team's round points = sum of all those marks (sum of every vote's count).
  for (const vote of Object.values(vmap)) {
    if (!vote || !vote.matchers) continue;
    for (const pid of vote.matchers) {
      const p = room.players.get(pid);
      if (p && p.team === judging) p.score += 1;
    }
  }

  if (judging === 'A') {
    room.current.judgedA = true;
    room.current.judging = 'B'; // now judge Team B
    room.phase = 'judge';
  } else {
    room.current.judgedB = true;
    room.current.judging = null;
    room.phase = 'roundEnd';
  }
  pushState(room);
}

function nextQuestion(room) {
  room.round += 1;
  if (room.round >= room.rounds) {
    room.phase = 'end'; room.current = null; pushState(room);
  } else {
    startRound(room);
  }
}

// ---------- Connections ----------
wss.on('connection', (ws) => {
  ws.playerId = null; ws.roomCode = null;
  ws.on('message', (raw) => { let m; try { m = JSON.parse(raw); } catch { return; } handleMessage(ws, m); });
  ws.on('close', () => {
    const room = ws.roomCode ? rooms.get(ws.roomCode) : null;
    if (!room || !ws.playerId) return;
    const p = room.players.get(ws.playerId);
    if (!p) return;
    p.connected = false; p.ws = null;
    if (room.phase === 'lobby') {
      room.players.delete(ws.playerId);
      if (room.hostId === ws.playerId) {
        const nx = [...room.players.values()][0]; room.hostId = nx ? nx.id : null;
      }
      if (room.players.size === 0) { rooms.delete(room.code); return; }
    } else {
      // mid-game disconnect: re-check gates so the game doesn't stall
      maybeAllAnswered(room);
      maybeAllVoted(room);
    }
    pushState(room);
  });
});

function handleMessage(ws, msg) {
  switch (msg.type) {
    case 'create': return onCreate(ws, msg);
    case 'join': return onJoin(ws, msg);
    case 'rejoin': return onRejoin(ws, msg);
    case 'setRounds': return onSetRounds(ws, msg);
    case 'draw': return onDraw(ws, msg);          // host triggers team draw
    case 'beginPlay': return onBeginPlay(ws, msg);// host starts round 1 after draft
    case 'answer': return onAnswer(ws, msg);
    case 'ready': return onReady(ws, msg);
    case 'vote': return onVote(ws, msg);
    case 'next': return onNext(ws, msg);
    case 'restart': return onRestart(ws, msg);
    case 'ping': return send(ws, 'pong', {});
    default: return;
  }
}

function cleanName(n) { return String(n || '').trim().slice(0, 18) || 'Spieler'; }

function onCreate(ws, msg) {
  const code = genCode(); const id = genId();
  const room = {
    code, hostId: id, players: new Map(),
    phase: 'lobby', round: 0, rounds: DEFAULT_ROUNDS,
    questionsUsed: new Set(), current: null, draft: null,
  };
  room.players.set(id, { id, name: cleanName(msg.name), team: 'A', ws, connected: true, score: 0 });
  rooms.set(code, room);
  ws.playerId = id; ws.roomCode = code;
  send(ws, 'joined', { you: id, code });
  pushState(room);
}

function onJoin(ws, msg) {
  const code = String(msg.code || '').toUpperCase().trim();
  const room = rooms.get(code);
  if (!room) return send(ws, 'errorMsg', { error: 'Lobby nicht gefunden. Code prüfen.' });
  if (room.phase !== 'lobby') return send(ws, 'errorMsg', { error: 'Spiel läuft bereits — Beitritt nicht möglich.' });
  if (room.players.size >= MAX_PLAYERS) return send(ws, 'errorMsg', { error: 'Lobby ist voll.' });
  const id = genId();
  // team is assigned later by random draw; place provisionally for display balance
  const team = teamSize(room, 'A') <= teamSize(room, 'B') ? 'A' : 'B';
  room.players.set(id, { id, name: cleanName(msg.name), team, ws, connected: true, score: 0 });
  ws.playerId = id; ws.roomCode = code;
  send(ws, 'joined', { you: id, code });
  pushState(room);
}

function onRejoin(ws, msg) {
  const code = String(msg.code || '').toUpperCase().trim();
  const room = rooms.get(code);
  if (!room) return send(ws, 'errorMsg', { error: 'Lobby existiert nicht mehr.' });
  const p = room.players.get(msg.you);
  if (!p) return send(ws, 'errorMsg', { error: 'Spieler nicht gefunden. Bitte neu beitreten.' });
  p.connected = true; p.ws = ws;
  ws.playerId = p.id; ws.roomCode = code;
  send(ws, 'joined', { you: p.id, code });
  pushState(room);
}

function onSetRounds(ws, msg) {
  const room = rooms.get(ws.roomCode);
  if (!room || room.phase !== 'lobby' || ws.playerId !== room.hostId) return;
  let r = parseInt(msg.rounds, 10);
  if (isNaN(r)) return;
  r = Math.max(MIN_ROUNDS, Math.min(MAX_ROUNDS, r));
  room.rounds = r;
  pushState(room);
}

function onDraw(ws, msg) {
  const room = rooms.get(ws.roomCode);
  if (!room || room.phase !== 'lobby' || ws.playerId !== room.hostId) return;
  if (room.players.size < MIN_PLAYERS) return send(ws, 'errorMsg', { error: `Mindestens ${MIN_PLAYERS} Spieler nötig.` });
  startDraft(room);
}

function onBeginPlay(ws, msg) {
  const room = rooms.get(ws.roomCode);
  if (!room || room.phase !== 'draft' || ws.playerId !== room.hostId) return;
  room.round = 0;
  room.questionsUsed = new Set();
  for (const p of room.players.values()) p.score = 0;
  startRound(room);
}

function onAnswer(ws, msg) {
  const room = rooms.get(ws.roomCode);
  if (!room || room.phase !== 'answer' || !room.current) return;
  const a = room.current.answers[ws.playerId];
  if (!a || a.ready) return;
  a.value = String(msg.value || '').slice(0, 120);
}

function onReady(ws, msg) {
  const room = rooms.get(ws.roomCode);
  if (!room || room.phase !== 'answer' || !room.current) return;
  const a = room.current.answers[ws.playerId];
  if (!a) return;
  if (typeof msg.value === 'string') a.value = msg.value.slice(0, 120);
  a.ready = true;
  pushState(room);
  maybeAllAnswered(room);
}

function onVote(ws, msg) {
  const room = rooms.get(ws.roomCode);
  if (!room || room.phase !== 'judge' || !room.current) return;
  const voter = room.players.get(ws.playerId);
  if (!voter) return;
  const judging = room.current.judging; // team being judged
  if (!judging) return;
  if (voter.team === judging) return; // can't vote on own team
  const vmap = judging === 'A' ? room.current.votesForA : room.current.votesForB;
  if (vmap[ws.playerId] !== undefined) return; // already voted
  // matchers: ids of players in the judged team who had the same answer (0, or 2..teamSize)
  const judgedIds = new Set(teamPlayers(room, judging).map(p => p.id));
  let matchers = Array.isArray(msg.matchers) ? msg.matchers.filter(id => judgedIds.has(id)) : [];
  // de-dupe
  matchers = [...new Set(matchers)];
  // a valid "match" is 0 (none) or at least 2 players
  if (matchers.length === 1) matchers = []; // 1 alone isn't a match
  vmap[ws.playerId] = { matchers };
  pushState(room);
  maybeAllVoted(room);
}

function onNext(ws, msg) {
  const room = rooms.get(ws.roomCode);
  if (!room || room.phase !== 'roundEnd' || ws.playerId !== room.hostId) return;
  nextQuestion(room);
}

function onRestart(ws, msg) {
  const room = rooms.get(ws.roomCode);
  if (!room || ws.playerId !== room.hostId) return;
  room.phase = 'lobby'; room.round = 0; room.current = null; room.draft = null;
  room.questionsUsed = new Set();
  for (const p of room.players.values()) p.score = 0;
  pushState(room);
}

server.listen(PORT, () => {
  console.log(`\n  Question Race — Online server running`);
  console.log(`  → http://localhost:${PORT}\n`);
});
