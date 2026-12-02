import { CommunityLifecycle } from './CommunityLifecycle';
export function Communities({ token, isSuperAdmin, isEmailVerified }) {
  return <CommunityLifecycle isSuperAdmin={isSuperAdmin} isEmailVerified={isEmailVerified} token={token} />;
}
