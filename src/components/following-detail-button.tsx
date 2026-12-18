import { Icon } from './icon';

export function FollowingDetailButton({ title, onClick }: { title: string; onClick: () => void }) {
  return <button type="button" className="following-detail-button" aria-label={`查看《${title}》详情`} aria-haspopup="dialog" title="详情" onClick={onClick}>
    <Icon name="info" className="h-4 w-4" />
  </button>;
}
