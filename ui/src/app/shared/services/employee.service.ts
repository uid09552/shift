import { Injectable } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Observable, catchError, forkJoin, map, of, throwError } from 'rxjs';
import { ImportColumnMapping, ImportPreview, importFormData } from '../components/import-dialog/import.models';

export interface Employee {
  id: string;
  name: string;
  email: string;
  /** Own contracted hours per week; null follows the tenant default. 0 = no target. */
  weekly_working_hours: number | null;
  /** What they are held to: the own value, or the tenant default. */
  effective_weekly_working_hours: number;
  available_shifts: Shift[];
  capabilities: Capability[];
}

export interface Capability {
  id: string;
  name: string;
}

export interface Shift {
  id: string;
  name: string;
}

export interface EmployeeProfile {
  id: string;
  name: string;
  email: string;
  weekly_working_hours: number | null;
  effective_weekly_working_hours: number;
  shifts: string[];
  capabilities: string[];
}

export interface PaginatedEmployeeResponse {
  data: Employee[];
  total: number;
  limit: number;
  offset: number;
}

export interface CreateEmployeeRequest {
  name: string;
  email: string;
  /** Omit or null to follow the tenant default. */
  weekly_working_hours?: number | null;
}

export interface AddCapabilityRequest {
  capability_id: string;
}

export interface AddAvailableShiftRequest {
  shift_id: string;
}

/**
 * What one employee may be planned for beyond the ward's rules. Nights and
 * weekends are per calendar month (null = no limit); whether they are a rule
 * or a target is the planner setting `personal_limits_mode`. `no_night_shifts`
 * is always a rule; `preferred_days_off` (0 = Monday … 6 = Sunday) a preference.
 */
export interface PersonalLimits {
  max_nights_per_month: number | null;
  max_weekends_per_month: number | null;
  /** On-call duties per calendar month (null = no limit). */
  max_on_call_per_month?: number | null;
  /** Home workstation: working elsewhere is "lent out", softly avoided by the planner. */
  home_workstation_id?: string | null;
  /** Pool staff float between wards: no home penalty, no lend cap. */
  is_pool?: boolean;
  /** Days per calendar month a non-pool employee may be lent out (null = no cap). */
  max_lent_per_month?: number | null;
  no_night_shifts: boolean;
  preferred_days_off: number[];
  /** YYYY-MM-DD; the labor-law profile applies JArbSchG while under 18. Planners and admins only. */
  date_of_birth?: string | null;
  /** MuSchG applies under the labor-law profile. Health-related: planners and admins only. */
  maternity_protection?: boolean;
}

export interface ImportResult {
  created: number;
  skipped: number;
  errors: { row: number; message: string }[];
}

/** Page size for screens that need every employee: a cut-off list shows people as missing. */
export const ALL_EMPLOYEES = 2000;

@Injectable({
  providedIn: 'root',
})
export class EmployeeService {
  private readonly apiUrl = '/api/v1';

  constructor(private http: HttpClient) {}

  getEmployeeProfiles(limit: number, offset: number): Observable<PaginatedEmployeeResponse> {
    const params = new HttpParams().set('limit', limit).set('offset', offset);
    return this.http.get<PaginatedEmployeeResponse>(`${this.apiUrl}/employees`, { params });
  }

  /** The employee record behind a sign-in address, or null when none matches (404). */
  getEmployeeByEmail(email: string): Observable<Employee | null> {
    return this.http
      .get<Employee>(`${this.apiUrl}/employees/email/${encodeURIComponent(email)}`)
      .pipe(catchError((err: HttpErrorResponse) => (err.status === 404 ? of(null) : throwError(() => err))));
  }

  getEmployeeDetail(id: string): Observable<EmployeeProfile> {
    return forkJoin({
      employee: this.http.get<Employee>(`${this.apiUrl}/employees/${id}`),
      capabilities: this.http.get<Capability[]>(`${this.apiUrl}/employees/${id}/capabilities`),
      shifts: this.http.get<Shift[]>(`${this.apiUrl}/employees/${id}/available-shifts`),
    }).pipe(
      map(({ employee, capabilities, shifts }) => ({
        id: employee.id,
        name: employee.name,
        email: employee.email,
        weekly_working_hours: employee.weekly_working_hours,
        effective_weekly_working_hours: employee.effective_weekly_working_hours,
        capabilities: capabilities.map((c) => c.name),
        shifts: shifts.map((s) => s.name),
      }))
    );
  }

  createEmployee(request: CreateEmployeeRequest): Observable<Employee> {
    return this.http.post<Employee>(`${this.apiUrl}/employees`, request);
  }

  /** `weekly_working_hours: null` puts the employee back on the tenant default; omitting it leaves it unchanged. */
  updateEmployee(id: string, body: { name?: string; email?: string; weekly_working_hours?: number | null }): Observable<Employee> {
    return this.http.put<Employee>(`${this.apiUrl}/employees/${id}`, body);
  }

  addEmployeeCapability(employeeId: string, request: AddCapabilityRequest): Observable<any> {
    return this.http.post(`${this.apiUrl}/employees/${employeeId}/capabilities`, request);
  }

  addEmployeeAvailableShift(employeeId: string, request: AddAvailableShiftRequest): Observable<any> {
    return this.http.post(`${this.apiUrl}/employees/${employeeId}/available-shifts`, request);
  }

  getPersonalLimits(employeeId: string): Observable<PersonalLimits> {
    return this.http.get<PersonalLimits>(`${this.apiUrl}/employees/${employeeId}/personal-limits`);
  }

  /** Replaces the employee's limits as a whole. */
  updatePersonalLimits(employeeId: string, limits: PersonalLimits): Observable<PersonalLimits> {
    return this.http.put<PersonalLimits>(`${this.apiUrl}/employees/${employeeId}/personal-limits`, limits);
  }

  deleteEmployee(employeeId: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/employees/${employeeId}`);
  }

  removeEmployeeCapability(employeeId: string, capabilityId: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/employees/${employeeId}/capabilities/${capabilityId}`);
  }

  removeEmployeeAvailableShift(employeeId: string, shiftId: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/employees/${employeeId}/available-shifts/${shiftId}`);
  }

  downloadTemplate(): Observable<Blob> {
    return this.http.get(`${this.apiUrl}/employees/template`, { responseType: 'blob' });
  }

  /** How `file` would be read, nothing written. `sheet` picks another sheet of the workbook. */
  previewImport(file: File, sheet?: string): Observable<ImportPreview> {
    return this.http.post<ImportPreview>(`${this.apiUrl}/employees/import/preview`, importFormData(file, { sheet }));
  }

  /** Imports `file`; `mapping` is what the user assigned, detection is used without it. */
  importFromFile(file: File, mapping?: ImportColumnMapping): Observable<ImportResult> {
    const parts = { mapping: mapping && JSON.stringify(mapping) };
    return this.http.post<ImportResult>(`${this.apiUrl}/employees/import`, importFormData(file, parts));
  }
}
