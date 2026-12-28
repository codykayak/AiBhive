import {
  applySendgridEvent,
  markBuyerUnsubscribed,
  previewAllTemplates,
  previewCampaign,
  sendCampaign,
  sendgridConfig,
  verifyUnsubscribeToken,
} from './buyerEmail.js';

export function registerBuyerEmailRoutes(app, db, { auth }) {
  app.get('/api/lead-agent/businesses/:businessId/email/templates', async (req, res) => {
    const user = await auth(req, res);
    if (!user) return;
    const cfg = sendgridConfig();
    return res.json({
      ok: true,
      businessId: req.params.businessId,
      templates: previewAllTemplates({ mailingAddress: cfg.mailingAddress }),
    });
  });

  app.post('/api/lead-agent/businesses/:businessId/email/campaign/preview', async (req, res) => {
    const user = await auth(req, res, { minRole: 'editor' });
    if (!user) return;
    try {
      const preview = await previewCampaign({ db, buyers: req.body?.buyers });
      return res.json({ ok: true, businessId: req.params.businessId, ...preview });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'preview failed' });
    }
  });

  app.post('/api/lead-agent/businesses/:businessId/email/campaign/send', async (req, res) => {
    const user = await auth(req, res, { minRole: 'owner' });
    if (!user) return;
    try {
      const result = await sendCampaign({ db, buyers: req.body?.buyers, body: req.body || {} });
      return res.json({ ok: true, businessId: req.params.businessId, ...result });
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message || 'send failed', code: err.code || null });
    }
  });

  app.get('/api/lead-agent/email/unsubscribe', async (req, res) => {
    const cfg = sendgridConfig();
    const parsed = verifyUnsubscribeToken(req.query?.token, cfg.unsubscribeSecret);
    if (!parsed) {
      return res.status(400).type('html').send('<p>This unsubscribe link is invalid or expired.</p>');
    }
    try {
      await markBuyerUnsubscribed(db, parsed);
      return res
        .type('html')
        .send('<p>You are unsubscribed from MacroREI cash-buyer emails. You will not be emailed again.</p>');
    } catch (err) {
      return res.status(500).type('html').send(`<p>Could not record unsubscribe: ${err.message}</p>`);
    }
  });

  app.post('/api/lead-agent/email/sendgrid-events', async (req, res) => {
    const events = Array.isArray(req.body) ? req.body : [req.body || {}];
    const results = [];
    for (const event of events) {
      results.push(await applySendgridEvent(db, event));
    }
    return res.json({ ok: true, results });
  });
}
