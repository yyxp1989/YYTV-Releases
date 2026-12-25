SELECT a.id,a.public_id,a.name,a.avatar,m.alias,m.finished_since,e.following,e.fan,
       f.scope IS NOT NULL AS mutual,a.bio,
       CASE WHEN e.following THEN a.watching_title END AS watching_title,f.scope,
       peer.finished_since IS NOT NULL AS shares_finished
FROM social_edges e JOIN social_people a ON a.id=e.peer
LEFT JOIN friendships f ON f.lo=min(e.viewer,e.peer) AND f.hi=max(e.viewer,e.peer)
LEFT JOIN members m ON m.scope=f.scope AND m.account=e.viewer
LEFT JOIN members peer ON peer.scope=f.scope AND peer.account=e.peer
WHERE e.viewer=?1
ORDER BY coalesce(m.alias,a.name),a.id
