import * as opportunityService from '../services/opportunity.service.js';

export async function discover(req, res) {
  const { community_id = null, offset = 0, limit = 100 } = req.validatedQuery || req.query;
  const items = await opportunityService.listOpportunities(req.app.locals.db, req.user, {
    communityId: community_id,
    offset,
    limit,
  });
  res.json(items);
}

export async function manageList(req, res) {
  const items = await opportunityService.listOpportunities(req.app.locals.db, req.user, {
    communityId: req.params.communityId,
    management: true,
  });
  res.json(items);
}

export async function detail(req, res) {
  const item = await opportunityService.getOpportunity(
    req.app.locals.db,
    req.params.opportunityId,
    req.user
  );
  res.json(item);
}

export async function create(req, res) {
  const item = await opportunityService.createOpportunity(
    req.app.locals.db,
    req.params.communityId,
    req.user,
    req.body
  );
  res.status(201).json(item);
}

export async function publish(req, res) {
  const item = await opportunityService.publishOpportunity(
    req.app.locals.db,
    req.params.opportunityId,
    req.user
  );
  res.json(item);
}

export async function update(req, res) {
  const item = await opportunityService.updateOpportunity(
    req.app.locals.db,
    req.params.opportunityId,
    req.user,
    req.body
  );
  res.json(item);
}

export async function join(req, res) {
  const reg = await opportunityService.joinOpportunity(
    req.app.locals.db,
    req.params.opportunityId,
    req.user
  );
  res.status(201).json(reg);
}

export async function myRegistration(req, res) {
  const reg = await opportunityService.getParticipantRegistration(
    req.app.locals.db,
    req.params.opportunityId,
    req.user
  );
  res.json(reg);
}

export async function complete(req, res) {
  const reg = await opportunityService.completeOpportunity(
    req.app.locals.db,
    req.params.opportunityId,
    req.user
  );
  res.json(reg);
}

export async function verify(req, res) {
  const { approve } = req.validatedQuery || req.query;
  const reg = await opportunityService.verifyOpportunity(
    req.app.locals.db,
    req.params.opportunityId,
    req.params.registrationId,
    req.user,
    approve
  );
  res.json(reg);
}

export async function registrations(req, res) {
  const items = await opportunityService.listRegistrations(
    req.app.locals.db,
    req.params.opportunityId,
    req.user
  );
  res.json(items);
}
