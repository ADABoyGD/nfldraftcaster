// Private multiplayer draft lobbies.
const crypto = require('crypto');
const { readJson, writeJson, sendJson, readBody, queryParam } = require('./_blob-store');

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TEAM_RE = /^[A-Z]{2,3}$/;

function lobbyPath(code) {
  return `lobbies/${code}.json`;
}

function nowIso() {
  return new Date().toISOString();
}

function makeId() {
  return crypto.randomBytes(8).toString('hex');
}

function makeToken() {
  return crypto.randomBytes(16).toString('hex');
}

function makeCode() {
  let out = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

function normalizeCode(raw) {
  const code = String(raw || '').trim().toUpperCase();
  if (!/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(code)) return null;
  return code;
}

function cleanName(raw) {
  const name = String(raw || '').trim().slice(0, 40);
  return name || null;
}

function cleanTeams(raw) {
  if (!Array.isArray(raw) || !raw.length) return null;
  const teams = [];
  for (const item of raw) {
    const code = String(item || '').trim().toUpperCase();
    if (!TEAM_RE.test(code)) return null;
    if (!teams.includes(code)) teams.push(code);
  }
  return teams.length ? teams : null;
}

function cleanDraftOrder(raw, rounds) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 260) return null;
  const order = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') return null;
    const o = Number(row.o);
    const r = Number(row.r);
    const team = String(row.team || '').trim().toUpperCase();
    if (!Number.isInteger(o) || o < 1 || o > 260) return null;
    if (!Number.isInteger(r) || r < 1 || r > 7 || r > rounds) return null;
    if (!TEAM_RE.test(team)) return null;
    order.push({ o, r, team, orig: row.orig ? String(row.orig).toUpperCase() : team });
  }
  return order;
}

function claimedTeams(lobby) {
  const set = new Set();
  for (const player of lobby.players || []) {
    for (const team of player.teams || []) set.add(team);
  }
  return set;
}

function publicLobby(lobby) {
  return {
    code: lobby.code,
    status: lobby.status,
    rounds: lobby.rounds,
    speed: lobby.speed,
    hostName: lobby.hostName,
    players: (lobby.players || []).map(p => ({ id: p.id, name: p.name, teams: (p.teams || []).slice() })),
    draftOrder: lobby.draftOrder || [],
    picks: lobby.picks || [],
    currentPickIndex: lobby.currentPickIndex || 0,
    updatedAt: lobby.updatedAt,
    version: lobby.version || 1,
  };
}

function findPlayer(lobby, token) {
  if (!token) return null;
  return (lobby.players || []).find(p => p.token === token) || null;
}

function bump(lobby) {
  lobby.version = (Number(lobby.version) || 1) + 1;
  lobby.updatedAt = nowIso();
}

async function loadLobby(code) {
  return readJson(lobbyPath(code));
}

async function saveLobby(lobby) {
  await writeJson(lobbyPath(lobby.code), lobby);
  return lobby;
}

async function handleCreate(body, res) {
  const hostName = cleanName(body.name || body.hostName);
  const rounds = Number(body.rounds);
  const speed = body.speed == null ? '1650' : String(body.speed);
  const teams = cleanTeams(body.teams);
  if (!hostName) return sendJson(res, 400, { ok: false, error: 'Host name is required' });
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 7) {
    return sendJson(res, 400, { ok: false, error: 'rounds must be an integer from 1 to 7' });
  }
  if (!teams) return sendJson(res, 400, { ok: false, error: 'Claim at least one team' });
  const draftOrder = cleanDraftOrder(body.draftOrder, rounds);
  if (!draftOrder) return sendJson(res, 400, { ok: false, error: 'draftOrder must list every pick for the selected rounds' });

  let code = makeCode();
  for (let i = 0; i < 8; i++) {
    const existing = await loadLobby(code);
    if (!existing) break;
    code = makeCode();
  }
  const playerId = makeId();
  const token = makeToken();
  const lobby = {
    code,
    status: 'waiting',
    rounds,
    speed,
    hostName,
    hostId: playerId,
    players: [{ id: playerId, name: hostName, teams, token }],
    draftOrder,
    picks: [],
    currentPickIndex: 0,
    updatedAt: nowIso(),
    version: 1,
  };
  await saveLobby(lobby);
  sendJson(res, 200, { code, playerId, token, lobby: publicLobby(lobby) });
}

async function handleJoin(body, res) {
  const code = normalizeCode(body.code);
  const name = cleanName(body.name);
  const teams = cleanTeams(body.teams);
  if (!code) return sendJson(res, 400, { ok: false, error: 'Enter a valid 6-character lobby code' });
  if (!name) return sendJson(res, 400, { ok: false, error: 'Name is required' });
  if (!teams) return sendJson(res, 400, { ok: false, error: 'Claim at least one unclaimed team' });
  const lobby = await loadLobby(code);
  if (!lobby) return sendJson(res, 404, { ok: false, error: 'Lobby not found' });
  if (lobby.status !== 'waiting') return sendJson(res, 409, { ok: false, error: 'This lobby is no longer accepting players' });
  const taken = claimedTeams(lobby);
  const clash = teams.filter(t => taken.has(t));
  if (clash.length) {
    return sendJson(res, 409, { ok: false, error: 'Those teams are already claimed: ' + clash.join(', '), teams: clash });
  }
  const playerId = makeId();
  const token = makeToken();
  lobby.players.push({ id: playerId, name, teams, token });
  bump(lobby);
  await saveLobby(lobby);
  sendJson(res, 200, { playerId, token, lobby: publicLobby(lobby) });
}

async function handleStart(body, res) {
  const code = normalizeCode(body.code);
  if (!code) return sendJson(res, 400, { ok: false, error: 'Enter a valid 6-character lobby code' });
  const lobby = await loadLobby(code);
  if (!lobby) return sendJson(res, 404, { ok: false, error: 'Lobby not found' });
  const player = findPlayer(lobby, body.token);
  if (!player || player.id !== lobby.hostId) return sendJson(res, 403, { ok: false, error: 'Only the host can start this lobby' });
  if (lobby.status === 'complete') return sendJson(res, 409, { ok: false, error: 'This lobby is already complete' });
  lobby.status = 'active';
  bump(lobby);
  await saveLobby(lobby);
  sendJson(res, 200, { ok: true, lobby: publicLobby(lobby) });
}

async function handlePick(body, res) {
  const code = normalizeCode(body.code);
  if (!code) return sendJson(res, 400, { ok: false, error: 'Enter a valid 6-character lobby code' });
  const lobby = await loadLobby(code);
  if (!lobby) return sendJson(res, 404, { ok: false, error: 'Lobby not found' });
  if (lobby.status !== 'active') return sendJson(res, 409, { ok: false, error: 'This lobby is not in an active draft' });
  const player = findPlayer(lobby, body.token);
  if (!player) return sendJson(res, 403, { ok: false, error: 'Invalid lobby token' });
  const idx = Number(lobby.currentPickIndex) || 0;
  const slot = (lobby.draftOrder || [])[idx];
  if (!slot) return sendJson(res, 409, { ok: false, error: 'No pick is on the clock' });
  const isCpu = !!body.isCpu;
  const ownsTeam = (player.teams || []).includes(slot.team);
  const hostCpu = isCpu && player.id === lobby.hostId && !claimedTeams(lobby).has(slot.team);
  if (!ownsTeam && !hostCpu) {
    return sendJson(res, 403, { ok: false, error: 'You do not own the team on the clock' });
  }
  const playerName = String(body.playerName || body.name || '').trim();
  if (!playerName || playerName.length > 80) {
    return sendJson(res, 400, { ok: false, error: 'playerName is required' });
  }
  if ((lobby.picks || []).some(p => p.playerName === playerName)) {
    return sendJson(res, 409, { ok: false, error: 'That player is already drafted' });
  }
  const rec = {
    pickNo: slot.o,
    round: slot.r,
    team: slot.team,
    playerName,
    pos: String(body.pos || '').trim().slice(0, 8),
    school: String(body.school || '').trim().slice(0, 80),
    by: isCpu ? 'cpu' : player.id,
  };
  lobby.picks = (lobby.picks || []).concat([rec]);
  lobby.currentPickIndex = idx + 1;
  if (lobby.currentPickIndex >= lobby.draftOrder.length) lobby.status = 'complete';
  bump(lobby);
  await saveLobby(lobby);
  sendJson(res, 200, { ok: true, lobby: publicLobby(lobby) });
}

module.exports = async function handler(req, res) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }
  try {
    if (method === 'GET') {
      const code = normalizeCode(queryParam(req, 'code'));
      if (!code) return sendJson(res, 400, { ok: false, error: 'Enter a valid 6-character lobby code' });
      const lobby = await loadLobby(code);
      if (!lobby) return sendJson(res, 404, { ok: false, error: 'Lobby not found' });
      sendJson(res, 200, publicLobby(lobby));
      return;
    }
    if (method === 'POST') {
      const body = await readBody(req);
      const action = String(body && body.action || '').trim().toLowerCase();
      if (action === 'create') return handleCreate(body, res);
      if (action === 'join') return handleJoin(body, res);
      if (action === 'start') return handleStart(body, res);
      if (action === 'pick') return handlePick(body, res);
      return sendJson(res, 400, { ok: false, error: 'Unknown lobby action' });
    }
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: 'Lobby store unavailable' });
  }
};
