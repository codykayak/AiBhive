import { Stack } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppErrorBoundary } from '../lib/ErrorBoundary';
import { AppProvider } from '../lib/context';

export default function RootLayout() {
  return (
    <AppErrorBoundary>
      <SafeAreaProvider>
        <AppProvider>
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen name="index" />
            <Stack.Screen name="(tabs)" />
            <Stack.Screen name="draft/[id]" />
          </Stack>
        </AppProvider>
      </SafeAreaProvider>
    </AppErrorBoundary>
  );
}
