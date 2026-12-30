/** 星：一颗星的样子，一排星（列表、左侧栏、筛选条件上），和标题下面用来标星的那一格。 */

import type { ArticleMeta, Stars } from '../../../shared/types';
import { patchArticle } from '../actions';
import { useT } from '../i18n';

/**
 * 标准的五角星：边是直的，角是尖的。点亮没点亮都是这一个形状，只差颜色。
 * 左右两只角的上沿是一条水平线，要正好落在整像素上（y = 4），不然那条边是糊的：改大小的时候留意。
 */
export function Star(): React.JSX.Element {
  return (
    <svg className="star" width="10" height="10" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true">
      <path d="M5 .367 6.18 4H10L6.91 6.245 8.09 9.878 5 7.633 1.91 9.878 3.09 6.245 0 4H3.82Z" />
    </svg>
  );
}

export function StarRow({ count }: { count: Stars }): React.JSX.Element {
  const t = useT();
  return (
    <span className="stars" role="img" aria-label={t.common.stars(count)} data-stars={count}>
      {Array.from({ length: count }, (_, i) => (
        <Star key={i} />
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
        <StarRow count={meta.stars} />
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
            <Star />
          </button>
        );
      })}
    </span>
  );
}
