import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DB_PATH, getDB } from '../db.js';

const root = process.env.MEETING_AUDIO_DIR || path.join(path.dirname(DB_PATH), 'meeting_audio');
const directory = id => path.join(root, path.basename(id));
export const audioPath = (id, key) => path.join(directory(id), path.basename(key));

export function audioType(buffer) {
  if (buffer.length < 12) return null;
  const start = buffer.toString('ascii', 0, 4);
  if (start === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WAVE') return 'audio/wav';
  if (start === 'OggS') return 'audio/ogg';
  if (start === 'fLaC') return 'audio/flac';
  if (buffer.readUInt32BE(0) === 0x1a45dfa3) return 'audio/webm';
  if (buffer.toString('ascii', 4, 8) === 'ftyp') return 'audio/mp4';
  if (start.startsWith('ID3') || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)) return 'audio/mpeg';
  return null;
}

export function saveMeetingAudio(projectId, meeting, file, mime) {
  const key = randomUUID();
  const name = path.basename(file.originalname || 'Voice recording').slice(0, 200);
  fs.mkdirSync(directory(projectId), { recursive: true, mode: 0o700 });
  const destination = audioPath(projectId, key);
  fs.writeFileSync(destination, file.buffer, { mode: 0o600, flag: 'wx' });
  try {
    getDB().prepare('UPDATE meetings SET audio_key = ?, audio_name = ?, audio_type = ?, audio_size = ?, updated_at = ? WHERE id = ? AND project_id = ?')
      .run(key, name, mime, file.size, Date.now(), meeting.id, projectId);
  } catch (err) {
    fs.rmSync(destination, { force: true });
    throw err;
  }
  removeMeetingAudio(projectId, meeting.audio_key);
}

export function removeMeetingAudio(projectId, key) {
  if (key) fs.rmSync(audioPath(projectId, key), { force: true });
}

export function removeProjectMeetingAudio(projectId) {
  fs.rmSync(directory(projectId), { recursive: true, force: true });
}
