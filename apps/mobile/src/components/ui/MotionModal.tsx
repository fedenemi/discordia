import { Modal, type ModalProps } from 'react-native';
import { MotionView } from './MotionView';
import { theme } from './theme';

/** Native dismissal stays immediate; only the visible presentation slides in. */
export function MotionModal({ children, ...props }: ModalProps) {
  return (
    <Modal backdropColor={theme.colors.background} {...props} animationType="none">
      <MotionView active={props.visible ?? true} style={{ flex: 1 }} distance={20}>
        {children}
      </MotionView>
    </Modal>
  );
}
