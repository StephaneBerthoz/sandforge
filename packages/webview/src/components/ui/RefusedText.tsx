import React from 'react';
import { useRefusalText } from '../../hooks/useRefusalText';

/** What SandForge refused, or left out, in the interface language: see `useRefusalText`. */
export const RefusedText: React.FC<{ text: string }> = ({ text }) => <>{useRefusalText(text)}</>;
