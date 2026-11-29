// One face for a person wherever the app shows people (Phase 28): their profile picture when they
// have one that the signed-in person may see, their initials otherwise. Decorative: the name is
// always written next to it, so screen readers skip it.

import { useState } from 'react';

import { initialsOf } from '../lib/avatar';

type Props = {
  name: string;
  /** The picture's address, or nothing for initials. */
  src?: string | undefined;
  className?: string;
};

export function Avatar({ name, src, className }: Props) {
  // a picture that fails to load (removed since the list was read) falls back to the initials
  const [failed, setFailed] = useState<string | null>(null);
  const show = src && failed !== src;
  return (
    <span className={className ? `avatar ${className}` : 'avatar'} aria-hidden="true">
      {show ? (
        <img
          src={src}
          alt=""
          draggable={false}
          onError={() => {
            setFailed(src);
          }}
        />
      ) : (
        initialsOf(name)
      )}
    </span>
  );
}
