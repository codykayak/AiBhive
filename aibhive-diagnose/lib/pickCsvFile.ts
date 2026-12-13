import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';
import { Platform } from 'react-native';

export async function pickCsvText(): Promise<{ name: string; text: string } | null> {
  if (Platform.OS === 'web') return pickWebCsv();
  return pickNativeCsv();
}

function pickWebCsv(): Promise<{ name: string; text: string } | null> {
  return new Promise((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new Error('CSV file picking needs a browser file dialog or the Android document picker.'));
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv,text/plain';
    let settled = false;
    const finish = (value: { name: string; text: string } | null) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(value);
    };
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        finish(null);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => finish({ name: file.name, text: String(reader.result ?? '') });
      reader.onerror = () => {
        if (settled) return;
        settled = true;
        input.remove();
        reject(new Error('Could not read that CSV.'));
      };
      reader.readAsText(file);
    };
    input.addEventListener('cancel', () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
}

async function pickNativeCsv(): Promise<{ name: string; text: string } | null> {
  const result = await getDocumentAsync({
    type: ['text/csv', 'text/comma-separated-values', 'text/plain', '*/*'],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled || !result.assets?.length) return null;
  const asset = result.assets[0];
  const text = await new File(asset.uri).text();
  return { name: asset.name || 'leads.csv', text };
}
