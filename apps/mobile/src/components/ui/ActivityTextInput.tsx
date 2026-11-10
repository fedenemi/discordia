import { useOptionalPresenceSession } from '@discordia/shared';
import type { ComponentPropsWithRef } from 'react';
import { TextInput } from 'react-native';

/** Keyboard edits may outlast the last touch. Report only their occurrence,
 * never text, and preserve native refs and the caller's ordinary input events.
 */
export function ActivityTextInput({
  onChangeText,
  ...props
}: ComponentPropsWithRef<typeof TextInput>) {
  const owner = useOptionalPresenceSession();
  return (
    <TextInput
      {...props}
      onChangeText={value => {
        owner?.recordActivity();
        onChangeText?.(value);
      }}
    />
  );
}
