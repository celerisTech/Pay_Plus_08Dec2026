# RBAC Security checklist: Standardized Permission Enforcement

This checklist confirms the security status of all high-stakes modules within the system. Every module listed has been explicitly integrated with the `hasPermission` framework to gate sensitive CRUD (Create, Read, Update, Delete) actions.

## 🛡️ Core Admin Modules
| Module | Module Key | View Gate | Create Gate | Edit Gate | Delete Gate |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Company Management** | `COMPANY` | ✅ | ✅ | ✅ | ✅ |
| **Department** | `DEPARTMENT` | ✅ | ✅ | ✅ | ✅ |
| **Designation** | `DESIGNATION` | ✅ | ✅ | ✅ | ✅ |
| **Employee Central** | `EMPLOYEE` | ✅ | ✅ | ✅ | ✅ |
| **User Management** | `USER_MANAGEMENT` | ✅ | ✅ | ✅ | ✅ |
| **Roles & Permissions** | `ROLE_PERMISSION` | ✅ | ✅ | ✅ | ✅ |
| **Permissions** | `PERMISSIONS` | ✅ | ✅ | ✅ | ✅ |
| **Permission Master** | `PERMISSION_MASTER` | ✅ | ✅ | ✅ | ✅ |

## 📦 Operational Modules
| Module | Module Key | View Gate | Create Gate | Edit Gate | Delete Gate |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Attendance** | `ATTENDANCE` | ✅ | ✅ | ✅ | ✅<sup>1</sup> |
| **Manual Attendance** | `MANUAL_ATTENDANCE` | ✅ | ✅ | ✅ | ✅ |
| **Biometric Sync** | `BIOMETRIC` | ✅ | ✅ | - | - |
| **Shift Management** | `SHIFT_MANAGEMENT` | ✅ | ✅ | ✅ | ✅ |
| **Shift Assignment** | `SHIFT_ASSIGNMENT` | ✅ | ✅ | ✅ | ✅ |
| **Trip Tracking** | `TRIP` | ✅ | ✅ | ✅ | ✅ |

## 💰 Financial & Payroll Modules
| Module | Module Key | View Gate | Create Gate | Edit Gate | Delete Gate |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Payroll Processing** | `PAYROLL` | ✅ | ✅ | ✅ | ✅ |
| **Salary Structure** | `SALARY_STRUCTURE` | ✅ | ✅ | ✅ | ✅ |
| **Reports** | `REPORTS` | ✅ | - | - | - |

> **Consolidated Modules Note:**
> - `ITD`: Consolidated into `PAYROLL` / `SALARY_STRUCTURE`.
> - `OT_MANAGEMENT`: Legacy placeholder removed (handled by `OVERTIME_HOURS` & `OT_AMOUNT`).
> - `INCENTIVE`: Consolidated into `PAYROLL` / `CALCULATE_PAYROLL` (managed directly inside Salary Calculation).
> - `OT_RULES` & `ADD_EMPLOYEE`: Consolidated into `EMPLOYEE` (Master > Employee).
> - `DATA_IMPORT`: Consolidated into `IMPORT` (Universal Master Import).

## 🗓️ Leave Management
| Module | Module Key | View Gate | Create Gate | Edit Gate | Delete Gate |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Leave Types** | `LEAVE_TYPE` | ✅ | ✅ | ✅ | ✅ |
| **Leave Allocation** | `LEAVE_ALLOCATION` | ✅ | ✅ | ✅ | ✅ |
| **Entitlements** | `LEAVE_ENTITLEMENT` | ✅ | ✅ | ✅ | ✅ |

---

## 🔐 Backend API Enforcement (Zero-Bypass)
The following API routes have been reinforced with server-side RBAC checks using the `checkPermission` helper. This ensures that even if a UI gate is bypassed, the server will reject unauthorized requests.

| API Route | Supported Methods | RBAC Key | Status |
| :--- | :--- | :--- | :---: |
| `/api/attendance` | GET, POST, DELETE | `ATTENDANCE` | ✅ |
| `/api/employee` | GET, POST | `EMPLOYEE` | ✅ |
| `/api/leave-request` | POST, PUT, DELETE | `LEAVE_ENTITLEMENT` | ✅<sup>2</sup> |
| `/api/payroll` | GET, POST, DELETE | `PAYROLL` | ✅ |
| `/api/biometric-sync` | GET, POST | `BIOMETRIC` | ✅ |
| `/api/itd` | GET, POST, DELETE | `ITD` | ✅ |
| `/api/company` | GET, POST | `COMPANY` | ✅ |
| `/api/department` | GET, POST, PUT, DELETE | `DEPARTMENT` | ✅ |
| `/api/designation` | GET, POST, PUT, DELETE | `DESIGNATION` | ✅ |
| `/api/incentive` | GET, POST, PUT, DELETE | `INCENTIVE` | ✅ |
| `/api/incentive-type` | GET, POST, PUT, DELETE | `INCENTIVE` | ✅ |
| `/api/overtime-rules` | GET, POST, PUT, DELETE | `OT_RULES` | ✅ |
| `/api/late-penalty-rules`| GET, POST, PUT, DELETE | `SETTINGS` | ✅ |
| `/api/leave-type` | GET, POST, PUT | `LEAVE_TYPE` | ✅ |
| `/api/leave_allocation` | GET, POST, DELETE | `LEAVE_ALLOCATION` | ✅ |
| `/api/leave-entitlements` | PUT | `LEAVE_ENTITLEMENT` | ✅ |

---

### **Notes on Implementation**
- **Zero-Bypass Policy**: The 'ADMIN' role bypass has been removed from the `PermissionsContext`. All roles must now be explicitly granted bits (1) for specific actions.
- **Data Resilience**: The system now correctly parses bitwise permissions regardless of their format (numeric 1, boolean true, or string "1").
- **Read Only UX**: In any module where a user has `can_view` but lacks `can_create`, the interface automatically replaces action buttons with **"READ ONLY"** status badges.
- **Key Standardization**: All module keys have been standardized to singular (e.g., `LEAVE_TYPE`) and matched exactly with the `pr_permission_master` seed data.
- **Backend Validation**: Every write operation (POST, PUT, DELETE) in major operational modules now verifies the user's session and module-specific permissions on the server before execution.

<sup>1</sup> Includes bulk history deletion protection.
<sup>2</sup> Standardized to map against `LEAVE_ENTITLEMENT` module permissions.
