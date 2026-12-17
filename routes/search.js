const express = require('express');
const VideoMeta = require('../schemas/VideoMeta');
const _ = require('lodash');
const { LISTED } = require('../utils/visibility');
const optionalVerifyToken = require('../middlewares/optionalVerifyToken');
const router = express.Router();

const CATEGORIES = ['Education', 'Entertainment'];
const PAGE_SIZE = 60; // at most this many results per page

/** A query parameter as a short string: arrays and objects (?q[a]=1) are ignored. */
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

router.get('/', optionalVerifyToken, async (req, res, next) => {
  try {
    const query = str(req.query.q);
    const category = CATEGORIES.includes(req.query.category) ? req.query.category : '';

    const searchConditions = { status: { $ne: 'processing' }, hiddenAt: null, ...LISTED };
    if (query) {
      searchConditions.$or = [
        { title: new RegExp(_.escapeRegExp(query), 'i') },
        { description: new RegExp(_.escapeRegExp(query), 'i') },
        { tags: query },
      ];
    }
    if (category) searchConditions.category = category;

    const videos = await VideoMeta.find(searchConditions)
      .sort({ uploadedAt: -1 })
      .limit(PAGE_SIZE)
      .populate('user', 'username avatarUrl')
      .lean();

    res.render('search-results', { videos, query, category, user: req.user });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
