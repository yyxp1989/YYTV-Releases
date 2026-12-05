import Link from 'next/link';
import { QIDIAN_CATEGORIES, type BookDiscoverySection } from '@/lib/books/catalog-model';

export function QidianCategories({ section, selected }: { section: BookDiscoverySection; selected?: string }) {
  return <nav className="book-novel-categories" aria-label="起点小说分类">
    <span>小说分类</span>
    <div>{QIDIAN_CATEGORIES.map(category => <Link
      key={category.id}
      aria-current={selected === category.id ? 'page' : undefined}
      href={`/library?${new URLSearchParams({ section, board: category.id ? 'qidian-category' : 'qidian-month', ...(category.id ? { tag: category.id } : {}) })}`}
    >{category.title}</Link>)}</div>
  </nav>;
}
