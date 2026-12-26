function record(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function playbackModel(response, vid) {
  const data = record(response?.data);
  if (!data) return null;
  const groups = [record(data['1004']), record(data.video_model_data), data];
  for (const group of groups) {
    const entry = record(group?.[vid]);
    if (entry) return record(entry.video_model) || entry;
  }
  // Unwrapped envelopes are only valid for a single-episode response.
  for (const group of groups) {
    if (!group || Object.keys(group).some(key => /^\d+$/.test(key))) continue;
    const model = record(group.video_model) || group;
    const responseId = model.vid ?? model.item_id ?? group.vid ?? group.item_id;
    if (responseId != null && String(responseId) !== String(vid)) continue;
    if (model.video_list || model.fallback_api) return model;
  }
  return null;
}

function playbackRows(value) {
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return []; }
  }
  return (Array.isArray(value) ? value : Object.values(record(value) || {})).flatMap(value => {
    const row = record(value);
    if (!row) return [];
    return [{ ...row, video_meta: record(row.video_meta), encrypt_info: record(row.encrypt_info) }];
  });
}

function playbackAddresses(row) {
  const urls = [];
  function append(value, depth = 0) {
    if (urls.length >= 16 || depth > 2) return;
    if (typeof value === 'string' && value.trim()) urls.push(value);
    else if (value && typeof value === 'object') {
      for (const candidate of Object.values(value)) append(candidate, depth + 1);
    }
  }
  for (const key of ['main_url', 'backup_url', 'backup_url_1', 'backup_url_2', 'backup_url_3', 'BackupPlayUrl', 'backup_url_list']) append(row[key]);
  return [...new Set(urls)];
}

module.exports = { playbackModel, playbackRows, playbackAddresses };
