import { Navigate, useLocation } from 'react-router-dom';
import { EmptyState } from './AppShell';

export function ProtectedRoute({
  session,
  requiredPlatformRole,
  requiredPlatformRoles,
  allowedCommunityRoles,
  communityRole,
  fallbackPath = '/organiser/dashboard',
  children,
}) {
  const location = useLocation();

  if (!session) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (requiredPlatformRole && session.user?.role !== requiredPlatformRole) {
    return (
      <EmptyState
        title="Platform administrator access required"
        description="Your account does not have permission to view this platform surface."
      />
    );
  }
  if (
    requiredPlatformRoles &&
    !requiredPlatformRoles.includes(session.user?.role)
  ) {
    return (
      <EmptyState
        title="Platform staff access required"
        description="Your account does not have permission to view this platform surface."
      />
    );
  }

  if (allowedCommunityRoles && !allowedCommunityRoles.includes(communityRole)) {
    return <Navigate to={fallbackPath} replace />;
  }

  return children;
}
