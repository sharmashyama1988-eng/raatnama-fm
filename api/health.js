module.exports = function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    ok: true,
    service: 'raatnama-fm-sync',
    channelId: process.env.YOUTUBE_CHANNEL_ID || 'UCpBFX70mq-c8Nb0YUYtJ7lQ',
    apiMode: process.env.YOUTUBE_API_KEY ? 'youtube-data-api-v3+rss' : 'youtube-rss-zero-key',
    timestamp: new Date().toISOString(),
  });
};
