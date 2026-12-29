import React, { Suspense, useEffect, useReducer, useState } from 'react';
import { loadsSettled, onLoadSettled } from '../../utils/loadOnce';

/** How long a part's code is waited for before its wait is shown. */
const WAIT_SHOWN_AFTER_MS = 300;

/** Props for {@link PartSuspense}. */
interface PartSuspenseProps {
  /** What stands in the part's place while its code is on its way. */
  fallback: React.ReactNode;
  children: React.ReactNode;
}

/**
 * A part's wait: in its place at once, so nothing around it moves twice, and
 * seen only once it has lasted. From a local disk the code is in within a few
 * milliseconds, too short for a skeleton to be worth drawing.
 */
const PartWait: React.FC<{ onSettled: () => void; children: React.ReactNode }> = ({
  onSettled,
  children,
}) => {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), WAIT_SHOWN_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  // After each render: a part drawn may itself wait for one of its own, whose
  // code can come before the browser has let this effect run.
  const settledWhenDrawn = loadsSettled();
  useEffect(() => onLoadSettled(onSettled, settledWhenDrawn));
  return <div className={shown ? 'contents' : 'contents invisible'}>{children}</div>;
};

/**
 * Suspense for the parts of a page that come in a chunk of their own
 * (`lazyPart`): a part is drawn the moment its code is in.
 *
 * React holds back what a boundary waited for until 300 ms after its fallback
 * was shown, when nothing but that wait asks for the render. Every tab, flow
 * and result card opened for the first time was blank that long, its code
 * already there. Here the load that settles asks for the render itself.
 */
export const PartSuspense: React.FC<PartSuspenseProps> = ({ fallback, children }) => {
  const [, drawAgain] = useReducer((times: number) => times + 1, 0);
  return (
    <Suspense fallback={<PartWait onSettled={drawAgain}>{fallback}</PartWait>}>{children}</Suspense>
  );
};
