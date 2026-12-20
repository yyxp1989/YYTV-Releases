import { Icon } from './icon';

export function PosterDetailsButton({ title, onClick, className, disabled }: {
  title: string; onClick: () => void; className?: string; disabled?: boolean;
}) {
  return <button type="button" className={className ? `poster-action-button ${className}` : 'poster-action-button'}
    aria-label={`查看《${title}》详情`} aria-haspopup="dialog" title="详情" disabled={disabled} onClick={onClick}>
    <Icon name="list" className="h-4 w-4" />
  </button>;
}
