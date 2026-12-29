/** 星：一排实心的星（列表、左侧栏、筛选条件上），和标题下面用来标星的那一格。 */

import { Star } from 'lucide-react';
import type { ArticleMeta, Stars } from '../../../shared/types';
import { patchArticle } from '../actions';
import { useT } from '../i18n';

export function StarRow({ count, size }: { count: Stars; size: number }): React.JSX.Element {
  const t = useT();
  return (
    <span className="stars" role="img" aria-label={t.common.stars(count)} data-stars={count}>
      {Array.from({ length: count }, (_, i) => (
        <Star key={i} size={size} />
      ))}
    </span>
  );
}

/** 点第几颗就是几颗星，再点一下同一颗就一颗也没有。只能看的文章：标着的显示出来，没有就什么都不显示。 */
export function StarPicker({ meta, disabled }: { meta: ArticleMeta; disabled: boolean }): React.JSX.Element | null {
  const t = useT();
  if (disabled) {
    if (meta.stars === 0) return null;
    return (
      <span className="meta-pill" data-testid="meta-stars">
        <StarRow count={meta.stars} size={15} />
      </span>
    );
  }
  return (
    <span
      className="meta-pill meta-stars"
      role="group"
      aria-label={t.common.stars(meta.stars)}
      onMouseDown={(e) => e.preventDefault()} // 不抢走正文里的光标：标完还能接着写
      data-testid="meta-stars"
    >
      {([1, 2, 3] as const).map((n) => {
        const label = n === meta.stars ? t.meta.clearStars : t.meta.setStars(n);
        return (
          <button
            key={n}
            className={n <= meta.stars ? 'on' : ''}
            title={label}
            aria-label={label}
            // 习惯双击的人，第二下不算：不然刚标上又去掉了
            onClick={(e) => e.detail < 2 && void patchArticle(meta.id, { stars: n === meta.stars ? 0 : n })}
            data-testid={`meta-star-${n}`}
          >
            <Star size={15} />
          </button>
        );
      })}
    </span>
  );
}
