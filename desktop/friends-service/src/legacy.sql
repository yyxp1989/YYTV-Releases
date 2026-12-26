INSERT INTO accounts(id,public_id,name)
  SELECT id,printf('L%07d',rowid),name FROM old_accounts;
INSERT INTO sessions(digest,account,expires,device,seen)
  SELECT digest,account,expires,'原预览设备',expires-2592000000 FROM old_sessions;
INSERT INTO scopes(id,kind) SELECT lo||hi,'direct' FROM old_friends;
INSERT INTO friendships(scope,lo,hi) SELECT lo||hi,lo,hi FROM old_friends;
INSERT INTO members(scope,account,finished_since)
  SELECT lo||hi,lo,lo_since FROM old_friends
  UNION ALL SELECT lo||hi,hi,hi_since FROM old_friends;
INSERT INTO threads(id,scope,media_key,media)
  SELECT id,lo||hi,media_key,media FROM old_threads;
INSERT INTO notes(seq,thread,author,text,status,at,request_id)
  SELECT seq,thread,author,text,status,at,request_id FROM old_notes;
INSERT INTO reads(thread,reader,seq) SELECT thread,reader,seq FROM old_reads;
