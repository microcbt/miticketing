import { env as defaultEnv } from '../config/env.js';
import * as promotionService from '../services/promotion.service.js';

export async function getPublic(req, res) {
  res.set('Cache-Control', 'no-store');
  const { surface } = req.validatedQuery || req.query;
  const items = await promotionService.deliverPromotions(
    req.app.locals.db,
    surface,
    null,
    req.app.locals.env || defaultEnv
  );
  res.json(items);
}

export async function getPersonal(req, res) {
  res.set('Cache-Control', 'private, no-store');
  const { surface } = req.validatedQuery || req.query;
  const items = await promotionService.deliverPromotions(
    req.app.locals.db,
    surface,
    req.user,
    req.app.locals.env || defaultEnv
  );
  res.json(items);
}

export async function candidates(req, res) {
  const { kind, q = '', offset = 0 } = req.validatedQuery || req.query;
  const items = await promotionService.listCandidates(req.app.locals.db, req.user, {
    kind,
    q,
    offset,
    config: req.app.locals.env || defaultEnv,
  });
  res.json(items);
}

export async function listing(req, res) {
  const { offset = 0 } = req.validatedQuery || req.query;
  const items = await promotionService.listPromotions(req.app.locals.db, req.user, { offset });
  res.json(items);
}

export async function create(req, res) {
  const item = await promotionService.savePromotion(req.app.locals.db, req.user, req.body);
  res.status(201).json(item);
}

export async function update(req, res) {
  const item = await promotionService.savePromotion(
    req.app.locals.db,
    req.user,
    req.body,
    req.params.promotionId
  );
  res.json(item);
}

export async function deactivate(req, res) {
  const result = await promotionService.deactivatePromotion(
    req.app.locals.db,
    req.user,
    req.params.promotionId,
    req.body.reason
  );
  res.json(result);
}
