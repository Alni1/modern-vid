// Watch party rooms (the synchronization itself runs over the WebSocket, see utils/party.js).
const express = require('express');
const rateLimit = require('express-rate-limit');
const party = require('../utils/party');
const { requireAuth } = require('../utils/auth');
const { requireActiveUser } = require('../middlewares/roles');

const router = express.Router();
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

/** At most 20 new rooms per hour from one address. */
const createLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many watch parties. Try again later.' },
});

router.post('/', createLimiter, requireActiveUser, wrap(async (req, res) => {
  const room = await party.create(req.user, req.body && req.body.video, req.body && req.body.position);
  if (!room) return res.status(404).json({ error: 'This video cannot be watched together.' });
  res.status(201).json(room);
}));

// Room information; the request also refreshes the sign-in cookie before the socket is opened.
router.get('/:id', requireAuth, (req, res) => {
  const room = party.get(req.params.id);
  if (!room) return res.status(404).json({ error: 'This watch party has ended.' });
  res.json(room);
});

module.exports = router;
