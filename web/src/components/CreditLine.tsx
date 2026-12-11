import { Fragment } from 'react';
import { Anchor } from '@mantine/core';
import { Link } from '@tanstack/react-router';
import type { TrackCredit } from '@musicmash/shared';

/** Renders a credit as printed, linking artists that are in the library. */
export function CreditLine({ credit }: { credit: TrackCredit }) {
  return (
    <>
      {credit.artists.map((artist, index) => (
        <Fragment key={`${index}-${artist.name}`}>
          {artist.artistId !== null ? (
            <Anchor
              inherit
              renderRoot={(props) => (
                <Link
                  to="/artist/$artistId"
                  params={{ artistId: artist.artistId as number }}
                  {...props}
                />
              )}
            >
              {artist.name}
            </Anchor>
          ) : (
            artist.name
          )}
          {artist.joinPhrase}
        </Fragment>
      ))}
    </>
  );
}
