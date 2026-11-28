import {
  createExtractor, extractText, extractProfilePicture, listProfiles, getProfile, createProfile, updateProfile,
  deleteProfile, importProfiles, exportProfiles,
  type RequestProfile, type BuiltInProfileId, type ProfileCategory,
  type ProfileRotationStrategy, type ProfileViewport, type ProfileMetadata, type ProfileOptions,
} from '../src';

async function profileTypes() {
  const id: BuiltInProfileId = 'mobile-2';
  const category: ProfileCategory = 'custom';
  const rotation: ProfileRotationStrategy = 'round-robin';
  const viewport: ProfileViewport = { width: 1280, height: 800 };
  const custom: RequestProfile = { id: 'custom-desktop', category, viewport, locale: 'de-AT', timezone: 'Europe/Vienna',
    headers: { 'Accept-Language': 'de-AT,de;q=0.9' }, deviceScaleFactor: 1, isMobile: false, hasTouch: false, colorScheme: 'dark' };
  const options: ProfileOptions = { profiles: ['notebook-1', 'desktop-1'], profileRotation: rotation };
  const client = createExtractor({ ...options, domainOptions: { 'example.com': { profile: id } } });
  client.configure({ profileRotation: 'off', profiles: ['desktop-1', 'desktop-2'] });
  const result = await client.extractText('https://example.com', { profile: custom });
  const metadata: ProfileMetadata = result.profile;
  const avatar = await extractProfilePicture('https://github.com/example');
  const avatarProfile: ProfileMetadata = avatar.profile;
  const socialId: string | null = avatar.data.profile;
  const socialAlias: string | null = avatar.socialProfile;
  const profile = await createProfile(custom, { profileDir: './profiles' });
  await updateProfile(profile.id, { colorScheme: 'light' });
  const profiles: RequestProfile[] = await listProfiles();
  const selected: RequestProfile = await getProfile('mobile-2');
  await importProfiles(await exportProfiles());
  await importProfiles([custom]);
  const removed: boolean = (await deleteProfile(custom.id)).removed;
  // @ts-expect-error unsupported rotation strategy
  await extractText('https://example.com', { profileRotation: 'sequential' });
  // @ts-expect-error viewport dimensions are numeric
  const badViewport: ProfileViewport = { width: '1280', height: 800 };
  // @ts-expect-error profiles must be a pool, rather than a comma-separated string
  client.configure({ profiles: 'mobile-1,mobile-2' });
  return [metadata, avatarProfile, socialId, socialAlias, profiles, selected, removed, badViewport];
}
void profileTypes;
