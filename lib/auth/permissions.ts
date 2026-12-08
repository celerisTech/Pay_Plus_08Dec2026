// Permission logic for role-based access control


export type PermissionAction = 'create' | 'view' | 'edit' | 'delete';


export interface Permission {
  module: string;
  can_create?: boolean;
  can_view?: boolean;
  can_edit?: boolean;
  can_delete?: boolean;
}


export interface Role {
  id: number;
  name: string;
  permissions: Permission[];
}

export interface User {
  id: number;
  username: string;
  roles: Role[];
}


// Check if user has permission for a module/action using booleans
export function hasPermission(user: User, module: string, action: PermissionAction): boolean {
  for (const role of user.roles) {
    for (const perm of role.permissions) {
      if (perm.module === module) {
        if (
          (action === 'create' && perm.can_create) ||
          (action === 'view' && perm.can_view) ||
          (action === 'edit' && perm.can_edit) ||
          (action === 'delete' && perm.can_delete)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

// Example usage in API route or page:
// if (!hasPermission(currentUser, 'salary', 'edit')) {
//   return res.status(403).json({ error: 'Forbidden' });
// }
