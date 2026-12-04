import { useState, type ReactNode } from 'react';
import { AspectRatio, Center, Image } from '@mantine/core';
import { IconDisc, IconUser } from '@tabler/icons-react';

interface ArtworkProps {
  src: string | null;
  alt: string;
  kind: 'artist' | 'album';
  radius?: string;
}

export function Artwork({ src, alt, kind, radius = 'sm' }: ArtworkProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const placeholder: ReactNode =
    kind === 'artist' ? <IconUser size="40%" stroke={1} /> : <IconDisc size="40%" stroke={1} />;

  return (
    <AspectRatio ratio={1}>
      {src && failedSrc !== src ? (
        <Image
          src={src}
          alt={alt}
          radius={radius}
          loading="lazy"
          fit="cover"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <Center
          bg="dark.6"
          c="dark.2"
          role="img"
          aria-label={alt}
          style={{ borderRadius: `var(--mantine-radius-${radius})` }}
        >
          {placeholder}
        </Center>
      )}
    </AspectRatio>
  );
}
