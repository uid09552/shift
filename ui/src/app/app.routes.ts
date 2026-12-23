import { Routes } from '@angular/router';
import { adminGuard, unsavedChangesGuard, writerGuard } from './shared/guards/form.guards';
import { ShiftFormComponent } from './pages/configuration/shifts/shift-form.component';
import { WorkstationFormComponent } from './pages/configuration/workstations/workstation-form.component';
import { EmployeeFormComponent } from './pages/planner/user-profiles/employee-form.component';
import { UserFormComponent } from './pages/configuration/users/user-form.component';
import { CapabilityFormComponent } from './pages/configuration/capabilities/capability-form.component';
import { OverviewComponent } from './pages/dashboard/overview/overview.component';
import { NotFoundComponent } from './pages/other-page/not-found/not-found.component';
import { AppLayoutComponent } from './shared/layout/app-layout/app-layout.component';
import { KalenderComponent } from './pages/planner/kalender/kalender.component';
import { EmployeeCalendarComponent } from './pages/planner/employee-calendar/employee-calendar.component';
import { SchedulerComponent } from './pages/planner/scheduler/scheduler.component';
import { FairnessComponent } from './pages/planner/fairness/fairness.component';
import { RotationsComponent } from './pages/planner/rotations/rotations.component';
import { UserProfilesComponent } from './pages/planner/user-profiles/user-profiles.component';
import { ShiftsComponent } from './pages/configuration/shifts/shifts.component';
import { WorkstationsComponent } from './pages/configuration/workstations/workstations.component';
import { CapabilitiesComponent } from './pages/configuration/capabilities/capabilities.component';
import { PlannerSettingsComponent } from './pages/configuration/planner-settings/planner-settings.component';
import { WishSettingsComponent } from './pages/configuration/wish-settings/wish-settings.component';
import { AuditLogComponent } from './pages/configuration/audit-log/audit-log.component';
import { UsersComponent } from './pages/configuration/users/users.component';
import { ChangesComponent } from './pages/planner/changes/changes.component';
import { LeaveComponent } from './pages/planner/leave/leave.component';
import { OpenShiftsComponent } from './pages/planner/open-shifts/open-shifts.component';
import { MyShiftsComponent } from './pages/dashboard/my-shifts/my-shifts.component';
import { NotificationSettingsComponent } from './pages/configuration/notifications/notification-settings.component';
import { StaffingRulesComponent } from './pages/configuration/staffing-rules/staffing-rules.component';
import { SetupComponent } from './pages/configuration/setup/setup.component';
import { ScenariosComponent } from './pages/planner/scenarios/scenarios.component';
import { RosterOverviewComponent } from './pages/dashboard/roster-overview/roster-overview.component';
import { featureGuard } from './shared/guards/feature.guard';
import { FeaturesComponent } from './pages/configuration/features/features.component';
import { ForecastComponent } from './pages/reports/forecast/forecast.component';

export const routes: Routes = [
  {
    path:'',
    component:AppLayoutComponent,
    canActivateChild:[featureGuard],
    children:[
      {
        path: '',
        component: RosterOverviewComponent,
        pathMatch: 'full',
        title: 'title.rosterOverview',
      },
      {
        path: 'dashboard',
        component: OverviewComponent,
        title: 'title.dashboard',
      },
      {
        path:'kalender',
        component:KalenderComponent,
        title:'title.schedule'
      },
      {
        // The day view is the Schedule page's Day view now. Kept as a redirect
        // so old links and bookmarks still open it.
        path:'day-view',
        redirectTo:'/kalender?view=day',
        pathMatch:'full'
      },
      {
        path:'employee-calendar',
        component:EmployeeCalendarComponent,
        title:'title.employeeCalendar'
      },
      {
        path:'scheduler',
        component:SchedulerComponent,
        title:'title.scheduleOptimizer',
        canActivate: [writerGuard]
      },
      {
        // Changes to published rosters: everyone's own, and for planners the
        // ward's changes nobody has acknowledged yet.
        path:'changes',
        component:ChangesComponent,
        title:'title.changes'
      },
      {
        // Phone-first page for staff: next shifts, open shifts, leave, swaps and changes.
        // The installed app (site.webmanifest) opens here.
        path:'my-shifts',
        component:MyShiftsComponent,
        title:'title.myShifts'
      },
      {
        // Employees ask for leave and see what became of it; planners decide,
        // see the year per person and set blackout periods and limits.
        path:'leave',
        component:LeaveComponent,
        title:'title.leave'
      },
      {
        // Slots nobody is planned on: employees who may take one volunteer, a planner assigns.
        path:'open-shifts',
        component:OpenShiftsComponent,
        title:'title.openShifts'
      },
      {
        // Skill-mix and pairing rules — planners and admins only.
        path:'staffing-rules',
        component:StaffingRulesComponent,
        canActivate:[writerGuard],
        data:{ listPath:'/' },
        title:'title.staffingRules'
      },
      {
        // The signed-in person's own e-mail notification choices.
        path:'notifications',
        component:NotificationSettingsComponent,
        title:'title.notifications'
      },
      {
        path:'rotations',
        component:RotationsComponent,
        title:'title.rotations'
      },
      {
        path:'fairness',
        component:FairnessComponent,
        title:'title.fairness'
      },
      {
        // The week clock; the address dates from the network graph it replaced.
        // Lazy. Viewers are sent to the overview.
        path:'ontology',
        loadComponent: () =>
          import('./pages/reports/ontology/ontology.component').then((m) => m.OntologyComponent),
        canActivate: [writerGuard],
        data: { listPath: '/' },
        title:'title.ontology'
      },
      {
        // The Ontology page was called Relationships. Kept as a redirect so old
        // links and bookmarks still open it; writerGuard on the target decides access.
        path:'relationships',
        redirectTo:'/ontology',
        pathMatch:'full'
      },
      {
        // Lazy: the only page that needs ECharts. Viewers are sent to the overview.
        path:'analytics',
        loadComponent: () =>
          import('./pages/reports/analytics/analytics.component').then((m) => m.AnalyticsComponent),
        canActivate: [writerGuard],
        data: { listPath: '/' },
        title:'title.analytics'
      },
      {
        path:'user-profiles',
        component:UserProfilesComponent,
        title:'title.userProfiles'
      },
      {
        path:'user-profiles/new',
        component:EmployeeFormComponent,
        title:'title.userProfiles',
        canActivate:[writerGuard],
        canDeactivate:[unsavedChangesGuard],
        data:{ listPath:'/user-profiles' }
      },
      {
        path:'user-profiles/:id/edit',
        component:EmployeeFormComponent,
        title:'title.userProfiles',
        canActivate:[writerGuard],
        canDeactivate:[unsavedChangesGuard],
        data:{ listPath:'/user-profiles' }
      },
      {
        path:'shifts',
        component:ShiftsComponent,
        title:'title.shifts'
      },
      {
        path:'shifts/new',
        component:ShiftFormComponent,
        title:'title.shifts',
        canActivate:[writerGuard],
        canDeactivate:[unsavedChangesGuard],
        data:{ listPath:'/shifts' }
      },
      {
        path:'shifts/:id/edit',
        component:ShiftFormComponent,
        title:'title.shifts',
        canActivate:[writerGuard],
        canDeactivate:[unsavedChangesGuard],
        data:{ listPath:'/shifts' }
      },
      {
        path:'workstations',
        component:WorkstationsComponent,
        title:'title.workstations'
      },
      {
        path:'workstations/new',
        component:WorkstationFormComponent,
        title:'title.workstations',
        canActivate:[writerGuard],
        canDeactivate:[unsavedChangesGuard],
        data:{ listPath:'/workstations' }
      },
      {
        path:'workstations/:id/edit',
        component:WorkstationFormComponent,
        title:'title.workstations',
        canActivate:[writerGuard],
        canDeactivate:[unsavedChangesGuard],
        data:{ listPath:'/workstations' }
      },
      {
        path:'capabilities',
        component:CapabilitiesComponent,
        title:'title.capabilities'
      },
      {
        path:'capabilities/new',
        component:CapabilityFormComponent,
        title:'title.capabilities',
        canActivate:[writerGuard],
        canDeactivate:[unsavedChangesGuard],
        data:{ listPath:'/capabilities' }
      },
      {
        path:'capabilities/:id/edit',
        component:CapabilityFormComponent,
        title:'title.capabilities',
        canActivate:[writerGuard],
        canDeactivate:[unsavedChangesGuard],
        data:{ listPath:'/capabilities' }
      },
      {
        // The standalone workstation calendar was a read-only week of what the
        // Schedule page already shows under "By workstation", over the same
        // confirmed plans. Kept as a redirect so old links and the assistant's
        // `navigate` page name still land somewhere sensible.
        path:'workstation-calendar',
        redirectTo:'kalender',
        pathMatch:'full'
      },
      {
        path:'planner-settings',
        component:PlannerSettingsComponent,
        title:'title.plannerSettings'
      },
      {
        path:'wish-settings',
        component:WishSettingsComponent,
        title:'title.wishSettings'
      },
      {
        path:'features',
        component:FeaturesComponent,
        canActivate:[adminGuard],
        data:{ listPath:'/' },
        title:'title.features'
      },
      {
        path:'users',
        component:UsersComponent,
        title:'title.users'
      },
      {
        path:'users/new',
        component:UserFormComponent,
        title:'title.users',
        canActivate:[adminGuard],
        canDeactivate:[unsavedChangesGuard],
        data:{ listPath:'/users' }
      },
      {
        // What-if scenarios, stored apart from real proposals (planners)
        path:'scenarios',
        component:ScenariosComponent,
        title:'title.scenarios',
        canActivate:[writerGuard],
      },
      {
        // Contracted hours against what the workstations need, months ahead (planners)
        path:'forecast',
        component:ForecastComponent,
        title:'title.forecast',
        canActivate:[writerGuard],
      },
      {
        // The first-run setup guide (admins); the overview links to it while setup is incomplete.
        path:'setup',
        component:SetupComponent,
        title:'title.setup',
        canActivate:[adminGuard],
      },
      {
        path:'audit-log',
        component:AuditLogComponent,
        title:'title.auditLog',
        canActivate:[writerGuard],
      },
    ]
  },
  // error pages
  {
    path:'**',
    component:NotFoundComponent,
    title:'title.notFound'
  },
];
