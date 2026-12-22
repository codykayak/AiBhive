/** After expo prebuild: copy SMS native module + patch AndroidManifest + MainApplication */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const nativeSrc = path.join(root, 'native', 'android');
const javaDest = path.join(root, 'android', 'app', 'src', 'main', 'java', 'com', 'aibhive', 'leadagent');

function copyNative() {
  fs.mkdirSync(javaDest, { recursive: true });
  for (const file of fs.readdirSync(nativeSrc)) {
    if (file.endsWith('.kt')) {
      fs.copyFileSync(path.join(nativeSrc, file), path.join(javaDest, file));
    }
  }
  const drawableSrc = path.join(nativeSrc, 'res', 'drawable');
  if (fs.existsSync(drawableSrc)) {
    const drawableDest = path.join(root, 'android', 'app', 'src', 'main', 'res', 'drawable');
    fs.mkdirSync(drawableDest, { recursive: true });
    for (const file of fs.readdirSync(drawableSrc)) {
      fs.copyFileSync(path.join(drawableSrc, file), path.join(drawableDest, file));
    }
  }
}

function patchManifest() {
  const manifestPath = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
  let xml = fs.readFileSync(manifestPath, 'utf8');
  const perms = [
    'android.permission.READ_CONTACTS',
    'android.permission.RECEIVE_BOOT_COMPLETED',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_SPECIAL_USE',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
    'android.permission.SCHEDULE_EXACT_ALARM',
    'android.permission.USE_EXACT_ALARM',
    'android.permission.WAKE_LOCK',
  ];
  for (const perm of perms) {
    if (!xml.includes(perm)) {
      xml = xml.replace('<manifest xmlns:android="http://schemas.android.com/apk/res/android">', `<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n  <uses-permission android:name="${perm}"/>`);
    }
  }
  if (!xml.includes('AutoReplyActionReceiver')) {
    const actionReceiver = `
    <receiver android:name=".AutoReplyActionReceiver" android:exported="false"/>`;
    xml = xml.replace('</application>', `${actionReceiver}\n  </application>`);
  }
  if (!xml.includes('RcsNotificationListener')) {
    const listener = `
    <service android:name=".RcsNotificationListener" android:exported="true" android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE">
      <intent-filter>
        <action android:name="android.service.notification.NotificationListenerService"/>
      </intent-filter>
    </service>`;
    xml = xml.replace('</application>', `${listener}\n  </application>`);
  }
  if (!xml.includes('SmsReceiver')) {
    const receiver = `
    <receiver android:name=".SmsReceiver" android:exported="true" android:permission="android.permission.BROADCAST_SMS">
      <intent-filter>
        <action android:name="android.provider.Telephony.SMS_RECEIVED"/>
      </intent-filter>
    </receiver>`;
    xml = xml.replace('</application>', `${receiver}\n  </application>`);
  }
  if (!xml.includes('AutomationKeepAliveService')) {
    const service = `
    <service android:name=".AutomationKeepAliveService" android:exported="false" android:directBootAware="true" android:stopWithTask="false" android:foregroundServiceType="specialUse">
      <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE" android:value="Keeps the MacroREI SMS outreach queue running unattended through the daily send window, including after boot." />
    </service>
    <receiver android:name=".AutomationBootReceiver" android:exported="true" android:directBootAware="true">
      <intent-filter>
        <action android:name="android.intent.action.BOOT_COMPLETED"/>
        <action android:name="android.intent.action.LOCKED_BOOT_COMPLETED"/>
        <action android:name="android.intent.action.MY_PACKAGE_REPLACED"/>
        <action android:name="android.intent.action.USER_UNLOCKED"/>
      </intent-filter>
    </receiver>
    <receiver android:name=".AutomationAlarmReceiver" android:exported="false" android:directBootAware="true"/>`;
    xml = xml.replace('</application>', `${service}\n  </application>`);
  }
  fs.writeFileSync(manifestPath, xml);
  console.log('Patched AndroidManifest.xml');
}

function findFiles(dir, name) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...findFiles(p, name));
    else if (ent.name === name) out.push(p);
  }
  return out;
}

function patchMainApplication() {
  const paths = findFiles(path.join(root, 'android'), 'MainApplication.kt');
  for (const p of paths) {
    let src = fs.readFileSync(p, 'utf8');
    if (!src.includes('import com.aibhive.leadagent.LeadAgentSmsPackage')) {
      src = src.replace(
        'import com.facebook.react',
        'import com.aibhive.leadagent.LeadAgentSmsPackage\nimport com.facebook.react',
      );
    }
    if (!src.includes('packages.add(LeadAgentSmsPackage())') && !src.includes('add(LeadAgentSmsPackage())')) {
      src = src.replace(
        /val packages = PackageList\(this\)\.packages[^\n]*/,
        'val packages = PackageList(this).packages.toMutableList()\n            packages.add(LeadAgentSmsPackage())',
      );
    }
    if (!src.includes('AutomationKeepAliveService.start')) {
      src = src.replace(
        'ApplicationLifecycleDispatcher.onApplicationCreate(this)',
        `ApplicationLifecycleDispatcher.onApplicationCreate(this)
    try {
      AutomationKeepAliveService.start(this)
    } catch (_: Exception) {
    }`,
      );
    }
    fs.writeFileSync(p, src);
    console.log('Patched', p);
  }
}

function syncVersionFromAppJson() {
  const gradlePath = path.join(root, 'android', 'app', 'build.gradle');
  const appJsonPath = path.join(root, 'app.json');
  if (!fs.existsSync(gradlePath) || !fs.existsSync(appJsonPath)) return;
  const expo = JSON.parse(fs.readFileSync(appJsonPath, 'utf8')).expo || {};
  const versionName = expo.version || '1.6.0';
  const versionCode = expo.android?.versionCode || 12;
  let src = fs.readFileSync(gradlePath, 'utf8');
  src = src.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);
  src = src.replace(/versionName\s+"[^"]*"/, `versionName "${versionName}"`);
  fs.writeFileSync(gradlePath, src);
  console.log(`Synced Android versionName ${versionName} versionCode ${versionCode}`);
}

function patchBundleEmbedded() {
  const gradlePath = path.join(root, 'android', 'app', 'build.gradle');
  if (!fs.existsSync(gradlePath)) return;
  let src = fs.readFileSync(gradlePath, 'utf8');
  if (src.includes('debuggableVariants = []')) {
    console.log('build.gradle already bundles JS in APK');
    return;
  }
  src = src.replace(
    /\/\* Variants \*\/[\s\S]*?\/\* Bundling \*\//,
    `/* Variants */
    // Embed JS in the APK — phone install must not require Metro on a dev PC.
    debuggableVariants = []

    /* Bundling */`,
  );
  fs.writeFileSync(gradlePath, src);
  console.log('Patched build.gradle — JS bundled in APK');
}

copyNative();
patchManifest();
patchMainApplication();
patchBundleEmbedded();
syncVersionFromAppJson();
console.log('Post-prebuild SMS bridge complete');
