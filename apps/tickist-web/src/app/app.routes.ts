import { inject } from '@angular/core';
import { Route, Router, UrlTree } from '@angular/router';
import { administratorGuard } from './features/admin/admin.guard';
import { LandingComponent } from './features/landing/landing.component';
import { supabaseAuthGuard } from './features/auth/auth.guard';
import { redirectIfAuthenticatedGuard } from './features/auth/redirect-if-authenticated.guard';
import { NotFoundComponent } from './features/not-found/not-found.component';
import { blogLocaleGuard } from './features/blog/blog-locale.guard';
import {
  NEW_COMPOSER_VALUE,
  PROJECT_COMPOSER_PARAM,
  TASK_COMPOSER_PARAM,
} from './features/task-fab/composer-modal.service';

function composerRedirect(param: string, id: string | undefined): UrlTree {
  return inject(Router).createUrlTree(['/app'], {
    queryParams: { [param]: id ?? NEW_COMPOSER_VALUE },
  });
}

export const appRoutes: Route[] = [
  {
    path: '',
    component: LandingComponent,
    canActivate: [redirectIfAuthenticatedGuard],
  },
  {
    // Outside the app shell: focus mode shows only the task and its clock.
    path: 'app/focus/:taskId',
    canActivate: [supabaseAuthGuard],
    loadComponent: () =>
      import('./features/focus/focus.component').then((m) => m.FocusComponent),
  },
  {
    path: 'app',
    canActivate: [supabaseAuthGuard],
    // Lazy, so the public landing page does not download the workspace.
    loadComponent: () =>
      import('./features/app-shell/app-viewport.component').then(
        (m) => m.AppViewportComponent
      ),
    children: [
      {
        path: '',
        loadComponent: () =>
          import('./features/dashboard/dashboard.component').then(
            (m) => m.DashboardComponent
          ),
      },
      {
        path: 'tasks',
        loadComponent: () =>
          import('./features/app-shell/app-shell.component').then(
            (m) => m.AppShellComponent
          ),
      },
      {
        path: 'tasks/:projectId',
        loadComponent: () =>
          import('./features/app-shell/app-shell.component').then(
            (m) => m.AppShellComponent
          ),
      },
      {
        path: 'tree',
        loadComponent: () =>
          import('./features/tree-view/tree-view.component').then(
            (m) => m.TreeViewComponent
          ),
      },
      {
        path: 'stats',
        loadComponent: () =>
          import('./features/statistics/statistics.component').then(
            (m) => m.StatisticsComponent
          ),
      },
      {
        path: 'time',
        loadComponent: () =>
          import('./features/time-report/time-report.component').then(
            (m) => m.TimeReportComponent
          ),
      },
      {
        path: 'team',
        loadComponent: () =>
          import('./features/team/team.component').then((m) => m.TeamComponent),
      },
      {
        path: 'admin/email',
        canActivate: [administratorGuard],
        loadComponent: () =>
          import('./features/admin/email-monitoring.component').then(
            (m) => m.EmailMonitoringComponent
          ),
      },
      {
        path: 'settings',
        loadComponent: () =>
          import('./features/app-shell/settings.component').then(
            (m) => m.SettingsComponent
          ),
      },
      {
        path: 'settings/connected-apps',
        loadComponent: () =>
          import('./features/app-shell/connected-apps.component').then(
            (m) => m.ConnectedAppsComponent
          ),
      },
      // Composers are dialogs over the current view; their former pages
      // redirect so old links keep opening them.
      {
        path: 'task/new',
        redirectTo: () => composerRedirect(TASK_COMPOSER_PARAM, undefined),
      },
      {
        path: 'task/:taskId/edit',
        redirectTo: ({ params }) =>
          composerRedirect(TASK_COMPOSER_PARAM, params['taskId']),
      },
      {
        path: 'project/new',
        redirectTo: () => composerRedirect(PROJECT_COMPOSER_PARAM, undefined),
      },
      {
        path: 'project/:projectId/edit',
        redirectTo: ({ params }) =>
          composerRedirect(PROJECT_COMPOSER_PARAM, params['projectId']),
      },
      {
        path: 'tags',
        loadComponent: () =>
          import('./features/tags/tag-view.component').then(
            (m) => m.TagViewComponent
          ),
      },
    ],
  },
  {
    path: 'legal/:document/:version',
    loadComponent: () =>
      import('./features/legal/legal-document.component').then(
        (m) => m.LegalDocumentComponent
      ),
  },
  {
    path: 'legal/:document',
    loadComponent: () =>
      import('./features/legal/legal-document.component').then(
        (m) => m.LegalDocumentComponent
      ),
  },
  {
    path: 'auth',
    loadChildren: () =>
      import('./features/auth/auth.routes').then((m) => m.AUTH_ROUTES),
  },
  {
    path: ':locale/blog',
    canActivate: [blogLocaleGuard],
    loadComponent: () =>
      import('./features/blog/blog-index.component').then(
        (m) => m.BlogIndexComponent
      ),
  },
  {
    path: ':locale/blog/page/:page',
    canActivate: [blogLocaleGuard],
    loadComponent: () =>
      import('./features/blog/blog-index.component').then(
        (m) => m.BlogIndexComponent
      ),
  },
  {
    path: ':locale/blog/category/:categorySlug/page/:page',
    canActivate: [blogLocaleGuard],
    loadComponent: () =>
      import('./features/blog/blog-index.component').then(
        (m) => m.BlogIndexComponent
      ),
  },
  {
    path: ':locale/blog/category/:categorySlug',
    canActivate: [blogLocaleGuard],
    loadComponent: () =>
      import('./features/blog/blog-index.component').then(
        (m) => m.BlogIndexComponent
      ),
  },
  {
    path: ':locale/blog/:slug',
    canActivate: [blogLocaleGuard],
    loadComponent: () =>
      import('./features/blog/blog-article.component').then(
        (m) => m.BlogArticleComponent
      ),
  },
  {
    path: '**',
    component: NotFoundComponent,
  },
];
