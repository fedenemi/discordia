import { Redirect, router } from 'expo-router';
import { useAuthSession } from '@discordia/shared';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

export default function AuthenticatedHomeRoute() {
  const { user, logOut: clearSession } = useAuthSession();
  if (!user) return <Redirect href="/" />;
  const { displayName, email } = user;
  function logOut() {
    clearSession();
    router.replace('/');
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <View style={styles.container}>
        <View accessibilityElementsHidden style={styles.check}>
          <Text style={styles.checkText}>✓</Text>
        </View>
        <Text style={styles.eyebrow}>Sesión de demostración</Text>
        <Text accessibilityRole="header" style={styles.title}>
          ¡Hola, {displayName}!
        </Text>
        <Text style={styles.description}>
          Este flujo usa datos simulados mientras se completa la integración con el
          servidor.
        </Text>
        <View style={styles.details}>
          <View style={styles.detailRow}>
            <Text style={styles.detailLabel}>Usuario</Text>
            <Text style={styles.detailValue}>{displayName}</Text>
          </View>
          <View style={[styles.detailRow, styles.detailRowLast]}>
            <Text style={styles.detailLabel}>Correo</Text>
            <Text style={styles.detailValue}>{email}</Text>
          </View>
        </View>
        <Pressable
          accessibilityRole="button"
          onPress={logOut}
          style={({ pressed }) => [
            styles.logoutButton,
            pressed ? styles.logoutPressed : undefined,
          ]}>
          <Text style={styles.logoutText}>Cerrar sesión</Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#0F0F19',
  },
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  check: {
    width: 68,
    height: 68,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 24,
    borderRadius: 34,
    backgroundColor: '#5B63F6',
  },
  checkText: {
    color: '#FFFFFF',
    fontSize: 30,
    fontWeight: '800',
  },
  eyebrow: {
    marginBottom: 12,
    color: '#7D84FF',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
  },
  title: {
    color: '#FFFFFF',
    fontSize: 30,
    fontWeight: '800',
    textAlign: 'center',
  },
  description: {
    maxWidth: 500,
    marginTop: 16,
    color: '#AAAAB7',
    fontSize: 16,
    lineHeight: 24,
    textAlign: 'center',
  },
  details: {
    width: '100%',
    maxWidth: 500,
    marginTop: 28,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#2B2D42',
    borderRadius: 10,
    backgroundColor: '#151522',
  },
  detailRow: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#2B2D42',
  },
  detailRowLast: {
    borderBottomWidth: 0,
  },
  detailLabel: {
    marginBottom: 4,
    color: '#9292A2',
    fontSize: 13,
  },
  detailValue: {
    color: '#F5F5F8',
    fontSize: 16,
  },
  logoutButton: {
    minWidth: 180,
    minHeight: 54,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 28,
    paddingHorizontal: 24,
    borderRadius: 10,
    backgroundColor: '#292B42',
  },
  logoutPressed: {
    backgroundColor: '#343650',
    transform: [{ scale: 0.99 }],
  },
  logoutText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
});
