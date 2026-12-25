import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';

export interface SlidingSegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
}

interface SlidingSegmentedProps<T extends string> {
  options: SlidingSegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
  ariaLabel?: string;
}

/**
 * Переключатель в стиле prism_ui SegmentedControl из FLClash: общая
 * пилюля-трек и «линза» с основной заливкой, которая перетекает к
 * выбранному сегменту пружиной с лёгким перелётом.
 */
export function SlidingSegmented<T extends string>({
  options,
  value,
  onChange,
  className = '',
  ariaLabel,
}: SlidingSegmentedProps<T>) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const activeIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const [thumb, setThumb] = useState({ x: 0, width: 0, ready: false });

  const measure = useCallback(() => {
    const track = trackRef.current;
    const buttons = track?.querySelectorAll<HTMLButtonElement>('.segmented-item');
    const active = buttons?.[activeIndex];
    if (!track || !active) return;
    const trackRect = track.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    setThumb({
      x: rect.left - trackRect.left,
      width: rect.width,
      ready: rect.width > 0,
    });
  }, [activeIndex]);

  useLayoutEffect(() => {
    measure();
  }, [measure, options.length]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(track);
    window.addEventListener('resize', measure);
    let alive = true;
    document.fonts?.ready.then(() => {
      if (alive) measure();
    });
    return () => {
      alive = false;
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [measure]);

  return (
    <div
      ref={trackRef}
      className={`sliding-segmented${className ? ` ${className}` : ''}`}
      role="group"
      aria-label={ariaLabel}
    >
      <span
        className={`sliding-segmented-thumb${thumb.ready ? ' is-ready' : ''}`}
        style={
          {
            '--seg-x': `${thumb.x}px`,
            '--seg-w': `${thumb.width}px`,
          } as CSSProperties
        }
        aria-hidden="true"
      />
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            className={`segmented-item${active ? ' is-active' : ''}`}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
