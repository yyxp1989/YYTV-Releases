INSERT INTO achievement_totals(account,finished) VALUES(?,?)
ON CONFLICT(account) DO UPDATE SET finished=max(finished,excluded.finished)
