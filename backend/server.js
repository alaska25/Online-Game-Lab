require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
app.use(cors());
app.use(express.json()); // Parse JSON requests

// Routes
const authRoutes = require('./routes/auth');
app.use('/api/auth', authRoutes);

// MongoDB Schema & Model (define before using them)
const GameRoomSchema = new mongoose.Schema({
  roomId: String,
  players: [{ name: String, symbol: String }],
  board: Array,
  currentTurn: String,
  winner: String
});
const GameRoom = mongoose.model('GameRoom', GameRoomSchema);

// Assume User model is imported or defined here (ensure it exists!)
// const User = require('./models/User'); // Uncomment if User is in a separate file

// Add leaderboard endpoint
app.get('/api/leaderboard', async (req, res) => {
  try {
    const users = await User.find()
      .sort({ wins: -1 })
      .select('-password -email -__v')
      .limit(10);
    res.json(users);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch leaderboard' });
  }
});

// Connect to MongoDB
mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log('MongoDB connected'))
  .catch(err => console.error('MongoDB connection error:', err));

// HTTP Server & Socket.IO Setup
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.FRONTEND_URL }
});

// Socket.IO Connection Logic (all socket handlers go HERE)
io.on('connection', (socket) => {
  console.log(`User connected: ${socket.id}`);

  // Create/join room
  socket.on('join-room', async (roomId, playerName) => {
    socket.join(roomId);
    let room = await GameRoom.findOne({ roomId });

    if (!room) {
      room = new GameRoom({
        roomId,
        players: [{ name: playerName, symbol: 'X' }],
        board: Array(9).fill(null),
        currentTurn: 'X',
        winner: null
      });
    } else if (room.players.length < 2) {
      room.players.push({ name: playerName, symbol: 'O' });
      room = await room.save();
      io.to(roomId).emit('room-ready', room.players);
    }

    await room.save();
    socket.emit('room-data', room);
  });

  // MERGED make-move handler (with stats update logic)
  socket.on('make-move', async (roomId, index, symbol) => {
    try {
      let room = await GameRoom.findOne({ roomId });
      if (!room || room.currentTurn !== symbol || room.winner || room.board[index]) return;

      // Update board and turn
      room.board[index] = symbol;
      room.currentTurn = symbol === 'X' ? 'O' : 'X';

      // Check winner
      const winPatterns = [
        [0,1,2], [3,4,5], [6,7,8],
        [0,3,6], [1,4,7], [2,5,8],
        [0,4,8], [2,4,6]
      ];
      let winner = winPatterns.some(pattern => 
        pattern.every(i => room.board[i] === symbol)
      ) ? symbol : null;
      
      if (winner) room.winner = winner;
      else if (!room.board.includes(null)) room.winner = 'Draw';

      // Update user stats if game ends
      if (room.winner) {
        const players = await User.find({ 
          username: { $in: room.players.map(p => p.name) } 
        });
        
        if (winner) {
          const winnerUser = players.find(p => p.username === room.players.find(p => p.symbol === winner).name);
          const loserUser = players.find(p => p.username !== winnerUser.username);
          winnerUser.wins += 1;
          loserUser.losses += 1;
          await Promise.all([winnerUser.save(), loserUser.save()]);
        } else {
          await Promise.all(players.map(async p => {
            p.draws += 1;
            return p.save();
          }));
        }
      }

      await room.save();
      io.to(roomId).emit('game-update', room);
    } catch (err) {
      console.error('Error handling make-move:', err);
    }
  });

  socket.on('disconnect', () => console.log(`User disconnected: ${socket.id}`));
});

// Start Server
const PORT = process.env.PORT || 5000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));