import { AppShell } from "@/components/AppShell";
import { AISettings } from "@/components/settings/AISettings";
import { ConnectorSettings } from "@/components/settings/ConnectorSettings";
import { ProfileSettings } from "@/components/settings/ProfileSettings";
import { VoiceSettings } from "@/components/settings/VoiceSettings";

export default function SettingsPage() {
  return (
    <AppShell toolbar={<h1 className="px-2 text-sm font-medium">Settings</h1>}>
      <VoiceSettings />
      <AISettings />
      <ConnectorSettings />
      <ProfileSettings />
    </AppShell>
  );
}
