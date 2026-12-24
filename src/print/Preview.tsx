import './print.css';

import {
  type ComponentPropsWithoutRef,
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { type PageSize, turned } from './sizes';

/** CSS pixels in an inch, fixed by the CSS standard. */
const PX_PER_IN = 96;

/** The space inside the backdrop's padding, in pixels. Null until measured. */
const Room = createContext<PageSize | null>(null);

/** A backdrop that scrolls. Pages inside it are centred, and shrink to fit it. */
export const PrintPreview = ({
  className = '',
  children,
  ...rest
}: ComponentPropsWithoutRef<'section'>) => {
  const ref = useRef<HTMLElement>(null);
  const [room, setRoom] = useState<PageSize | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const css = getComputedStyle(el);
      const width = el.clientWidth - Number.parseFloat(css.paddingLeft) - Number.parseFloat(css.paddingRight);
      const height = el.clientHeight - Number.parseFloat(css.paddingTop) - Number.parseFloat(css.paddingBottom);
      setRoom((was) => (was?.width === width && was.height === height ? was : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <section ref={ref} className={`preview ${className}`} {...rest}>
      <Room value={room}>{children}</Room>
    </section>
  );
};

/** Below this the page stops shrinking and the backdrop scrolls instead. */
const SMALLEST = 0.25;

/** One sheet of paper. Its content is laid out in real inches. */
export const PrintPage = ({
  size,
  orientation = 'portrait',
  margins = 0,
  showMargins = false,
  className = '',
  children,
}: {
  size: PageSize;
  orientation?: 'portrait' | 'landscape';
  /** Inches, the same on all four sides. */
  margins?: number;
  showMargins?: boolean;
  className?: string;
  children: ReactNode;
}) => {
  const room = useContext(Room);
  const { width, height } = turned(size, orientation);
  const fit = room
    ? Math.min(1, room.width / (width * PX_PER_IN), room.height / (height * PX_PER_IN))
    : 1;
  const scale = Math.max(SMALLEST, fit);
  const inches = (n: number) => `${String(n)}in`;

  return (
    <div
      className={`preview-page ${className}`}
      style={{ width: inches(width * scale), height: inches(height * scale) }}
    >
      <div
        className="preview-sheet"
        style={{ width: inches(width), height: inches(height), transform: `scale(${String(scale)})` }}
      >
        {children}
        {showMargins && <div className="preview-margins" style={{ inset: inches(margins) }} />}
      </div>
    </div>
  );
};
