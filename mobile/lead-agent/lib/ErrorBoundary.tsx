import AsyncStorage from '@react-native-async-storage/async-storage';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AMBER, INK } from './brand';

type Props = { children: React.ReactNode };
type State = { error: Error | null; nonce: number };

export class AppErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null, nonce: 0 };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  reset = async () => {
    await AsyncStorage.multiRemove(['leadagent.businesses', 'leadagent.leads.macrorei']).catch(() => {});
    this.setState((s) => ({ error: null, nonce: s.nonce + 1 }));
  };

  render() {
    if (this.state.error) {
      return (
        <View style={styles.wrap}>
          <Text style={styles.title}>Lead Agent hit a problem</Text>
          <Text style={styles.body}>
            The saved list on this phone could not be read. Reset local cache and open the app again. Outreach
            resumes after you tap Allow and start if permissions are not granted yet.
          </Text>
          <Text style={styles.detail}>{this.state.error.message}</Text>
          <Pressable style={styles.btn} onPress={() => void this.reset()}>
            <Text style={styles.btnText}>Reset and continue</Text>
          </Pressable>
        </View>
      );
    }
    return <React.Fragment key={this.state.nonce}>{this.props.children}</React.Fragment>;
  }
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: INK, padding: 24, justifyContent: 'center' },
  title: { color: AMBER, fontSize: 24, fontWeight: '800' },
  body: { color: '#e2e8f0', marginTop: 12, lineHeight: 22 },
  detail: { color: '#94a3b8', marginTop: 16, fontSize: 12 },
  btn: { marginTop: 24, backgroundColor: AMBER, paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  btnText: { color: INK, fontWeight: '800', fontSize: 16 },
});
