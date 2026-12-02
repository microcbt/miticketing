import { getDb } from '../config/db.js';
import * as personalArchiveService from '../services/personalArchive.service.js';

export async function getArchives(req, res) {
  const db = req.app?.locals?.db || getDb();
  const rows = await personalArchiveService.listArchives(db, req.user);
  return res.status(200).json(rows);
}

export async function getPersonalItems(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { kind } = req.params;
  const offset = req.validatedQuery?.offset ?? 0;
  const items = await personalArchiveService.personalItems(db, req.user, kind, offset);
  return res.status(200).json(items);
}

export async function archiveItem(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { kind, itemId } = req.params;
  await personalArchiveService.setArchive(db, req.user, kind, itemId, true);
  return res.status(204).send();
}

export async function unarchiveItem(req, res) {
  const db = req.app?.locals?.db || getDb();
  const { kind, itemId } = req.params;
  await personalArchiveService.setArchive(db, req.user, kind, itemId, false);
  return res.status(204).send();
}
