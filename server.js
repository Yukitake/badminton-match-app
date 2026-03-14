const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const os = require('os');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public'), {
  etag: false,
  lastModified: false,
  setHeaders: (res) => {
    res.setHeader('Cache-Control', 'no-store');
  },
}));

app.get('/join', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'join.html'));
});

// ゲーム状態
let state = {
  players: [],    // { id, name }
  rounds: [],     // { id, courts: [{team1, team2}], sitting: [], done: false }
  generated: false,
  needsRegeneration: false,
};

let nextPlayerId = 1;

function getLocalIP() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return 'localhost';
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function generateRounds(players, numRounds) {
  const rounds = [];
  const numCourts = Math.floor(players.length / 4);
  // 各プレイヤーの出場回数を追跡
  const playCounts = {};
  players.forEach(p => { playCounts[p.id] = 0; });

  for (let i = 0; i < numRounds; i++) {
    // 出場回数が少ない順に並べ、同率はランダム
    const sorted = [...players].sort((a, b) => {
      const diff = playCounts[a.id] - playCounts[b.id];
      return diff !== 0 ? diff : Math.random() - 0.5;
    });

    // 先頭 numCourts*4 人がこのラウンドの出場者
    const playing = sorted.slice(0, numCourts * 4);
    const sitting = sorted.slice(numCourts * 4);

    // 出場者内でランダムにペアを組む
    const shuffled = shuffle(playing);
    const courts = [];
    for (let j = 0; j < numCourts; j++) {
      const g = shuffled.slice(j * 4, j * 4 + 4);
      courts.push({
        id: j + 1,
        team1: [g[0], g[1]],
        team2: [g[2], g[3]],
      });
      g.forEach(p => { playCounts[p.id]++; });
    }

    rounds.push({ id: i + 1, courts, sitting, done: false });
  }
  return rounds;
}

function broadcast() {
  io.emit('state', state);
}

io.on('connection', (socket) => {
  socket.emit('state', state);

  socket.on('getState', () => {
    socket.emit('state', state);
  });

  // プレイヤー参加
  socket.on('join', ({ name }) => {
    name = (name || '').trim();
    if (!name) return socket.emit('joinError', '名前を入力してください');
    if (state.players.find((p) => p.name === name)) {
      return socket.emit('joinError', '同じ名前が既に登録されています');
    }
    const player = { id: nextPlayerId++, name };
    state.players.push(player);
    socket.emit('joinSuccess', player);
    if (state.generated) state.needsRegeneration = true;
    broadcast();
  });

  // スケジュール生成
  socket.on('generate', ({ numRounds }) => {
    if (state.players.length < 4) return;
    const n = Math.max(1, Math.min(parseInt(numRounds) || 10, 30));
    const doneRounds = state.rounds.filter(r => r.done);
    const newRounds = generateRounds(state.players, n);
    const offset = doneRounds.length;
    newRounds.forEach((r, i) => { r.id = offset + i + 1; });
    state.rounds = [...doneRounds, ...newRounds];
    state.generated = true;
    state.needsRegeneration = false;
    broadcast();
  });

  // 試合終了 → グレーアウト
  socket.on('markDone', ({ roundId }) => {
    const round = state.rounds.find((r) => r.id === roundId);
    if (round) round.done = !round.done; // トグル
    broadcast();
  });

  // プレイヤー削除
  socket.on('removePlayer', ({ playerId }) => {
    state.players = state.players.filter((p) => p.id !== playerId);
    if (state.generated) {
      // 完了済みラウンドを保持し、未完了ラウンドをクリア
      state.rounds = state.rounds.filter(r => r.done);
      state.needsRegeneration = true;
    }
    broadcast();
  });

  // リセット
  socket.on('reset', () => {
    state = { players: [], rounds: [], generated: false, needsRegeneration: false };
    nextPlayerId = 1;
    broadcast();
  });
});

// QRコード
app.get('/api/qrcode', async (req, res) => {
  const protocol = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.headers.host;
  const url = `${protocol}://${host}/join`;
  try {
    const qr = await QRCode.toDataURL(url, {
      width: 256, margin: 2,
      color: { dark: '#1e3a5f', light: '#ffffff' },
    });
    res.json({ qr, url });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  const ip = getLocalIP();
  console.log('\n🏸 バドミントン組み合わせアプリ\n');
  console.log(`  ローカル:    http://localhost:${PORT}`);
  console.log(`  ネットワーク: http://${ip}:${PORT}`);
  console.log(`  参加URL:     http://${ip}:${PORT}/join\n`);
});
