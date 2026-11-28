import { useState, type CSSProperties } from 'react';
import type { AssistantBlock } from '../../state/chatTypes';
import { artifactImageUrl } from '../../services/api/artifacts';
import { Lightbox } from './Lightbox';
import './ImageBlockView.css';

type ImageBlock = Extract<AssistantBlock, { kind: 'image' }>;
type Zoom = { src: string; filename: string; mimeType: string; size: number; caption?: string };
type PixelSize = { width: number; height: number };

/**
 * The frame is the picture's own box: never wider than the column or the
 * picture, and never taller than 3/4 of the column (the 4:3 frame's height).
 */
function frameStyle({ width, height }: PixelSize): CSSProperties {
  return { width: `min(100%, ${width}px, calc(75% * ${width} / ${height}))`, aspectRatio: `${width} / ${height}` };
}

function storedSize(b: ImageBlock): PixelSize | undefined {
  return b.width && b.height ? { width: b.width, height: b.height } : undefined;
}

function sameRatio(a: PixelSize, width: number, height: number): boolean {
  return Math.abs(a.width / a.height - width / height) <= 0.01 * (width / height);
}

export function ImageBlockView({ blocks }: { blocks: readonly AssistantBlock[] }) {
  const [zoom, setZoom] = useState<Zoom | null>(null);
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  // Sizes read from the loaded picture: a message saved without one, or one
  // whose stored size disagrees (an EXIF turn the header read missed).
  const [loaded, setLoaded] = useState<ReadonlyMap<string, PixelSize>>(() => new Map());
  const images = blocks.filter((b): b is ImageBlock => b.kind === 'image');
  if (images.length === 0) return null;
  return (
    <div className="t-image-block" style={{ margin: '8px 0' }}>
      {images.map((b) => {
        const src = artifactImageUrl(b.workspaceId, b.path);
        if (broken.has(src)) {
          return (
            <figure key={b.id} style={{ margin: 0 }}>
              <div style={{ fontSize: 'var(--fs-md)', color: 'var(--term-muted)', fontStyle: 'italic' }}>image unavailable</div>
              {b.caption && <figcaption style={{ fontSize: 'var(--fs-md)', color: 'var(--term-muted)', marginTop: 4 }}>{b.caption}</figcaption>}
            </figure>
          );
        }
        const size = loaded.get(src) ?? storedSize(b);
        return (
          <figure key={b.id} style={{ margin: 0 }}>
            <button
              type="button"
              className="t-image-frame"
              data-sized={size ? '' : undefined}
              style={size ? frameStyle(size) : undefined}
              aria-label={b.caption || 'Open image'}
              onClick={() =>
                setZoom({
                  src,
                  filename: b.path.split('/').pop() || b.path,
                  mimeType: b.mimeType,
                  size: b.size,
                  caption: b.caption,
                })
              }
            >
              <img
                src={src}
                alt={b.caption ?? ''}
                width={size?.width}
                height={size?.height}
                loading="lazy"
                onLoad={(e) => {
                  const { naturalWidth: width, naturalHeight: height } = e.currentTarget;
                  if (!width || !height || (size && sameRatio(size, width, height))) return;
                  setLoaded((prev) => new Map(prev).set(src, { width, height }));
                }}
                onError={() => setBroken((prev) => new Set(prev).add(src))}
              />
            </button>
            {b.caption && <figcaption style={{ fontSize: 'var(--fs-md)', color: 'var(--term-muted)', marginTop: 4 }}>{b.caption}</figcaption>}
          </figure>
        );
      })}
      {zoom && (
        <Lightbox
          src={zoom.src}
          alt={zoom.caption ?? ''}
          filename={zoom.filename}
          mimeType={zoom.mimeType}
          size={zoom.size}
          caption={zoom.caption}
          onClose={() => setZoom(null)}
        />
      )}
    </div>
  );
}
