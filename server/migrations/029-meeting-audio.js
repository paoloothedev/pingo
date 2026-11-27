export const id = '029-meeting-audio';

export function up(db) {
  db.exec(`ALTER TABLE meetings ADD COLUMN audio_key TEXT;
    ALTER TABLE meetings ADD COLUMN audio_name TEXT;
    ALTER TABLE meetings ADD COLUMN audio_type TEXT;
    ALTER TABLE meetings ADD COLUMN audio_size INTEGER;`);
}
