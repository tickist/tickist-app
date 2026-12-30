import { ProfileMetadataSchema } from '../../config/profile-metadata';
import { IconComponent } from '../../core/ui/icon.component';
import { AppDatePipe } from '../../core/time/date-format';
import {
  Component,
  computed,
  effect,
  inject,
  signal,
  OnDestroy,
  ChangeDetectionStrategy,
  ElementRef,
  ViewChild,
  DestroyRef,
  afterNextRender,
  viewChild,
} from '@angular/core';
import {
  RouterOutlet,
  RouterLink,
  Router,
  NavigationEnd,
} from '@angular/router';
import { NgOptimizedImage } from '@angular/common';
import { CdkScrollable } from '@angular/cdk/scrolling';
import { SupabaseSessionService } from '../auth/supabase-session.service';
import { SupabaseAuthService } from '../auth/supabase-auth.service';
import { NotificationDataService } from '../../data/notification-data.service';
import { EmailMonitoringService } from '../../data/email-monitoring.service';
import { AppViewStateService } from './app-view-state.service';
import { AppSidebarComponent } from './app-sidebar.component';
import { TaskFabComponent } from '../task-fab/task-fab.component';
import { filter, Subscription } from 'rxjs';
import { ThemeService } from '../../core/ui/theme.service';
import {
  DEFAULT_WORKSPACE_THEME,
  themeSwatch,
} from '../../core/ui/workspace-theme';
import { useWorkspaceTheme } from './workspace-theme-effect';
import { ModalDialogDirective } from '../../core/ui/modal-dialog.directive';
import { AnchoredPopoverDirective } from '../../core/ui/anchored-popover.directive';
import { ProjectIconComponent } from '../../core/ui/project-icon.component';
import {
  WorkspaceDataService,
  type Workspace,
} from '../../data/workspace-data.service';
import { environment } from '../../../environments/environment';
import {
  TimeTrackingService,
  formatClock,
} from '../../data/time-tracking.service';
import { TaskDataService } from '../../data/task-data.service';

@Component({
  selector: 'app-viewport',
  standalone: true,
  imports: [
    CdkScrollable,
    IconComponent,
    RouterOutlet,
    RouterLink,
    AppDatePipe,
    NgOptimizedImage,
    AppSidebarComponent,
    TaskFabComponent,
    ProjectIconComponent,
    ModalDialogDirective,
    AnchoredPopoverDirective,
  ],
  templateUrl: './app-viewport.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './app-viewport.component.css',
})
export class AppViewportComponent implements OnDestroy {
  private readonly session = inject(SupabaseSessionService);
  private readonly auth = inject(SupabaseAuthService);
  private readonly notificationsService = inject(NotificationDataService);
  readonly emailMonitoring = inject(EmailMonitoringService);
  private readonly viewState = inject(AppViewStateService);
  private readonly router = inject(Router);
  private readonly themeService = inject(ThemeService);
  private readonly taskData = inject(TaskDataService);
  readonly timer = inject(TimeTrackingService);
  readonly runningClock = computed(() =>
    formatClock(this.timer.sessionSeconds())
  );
  readonly runningTaskName = computed(() => {
    const taskId = this.timer.running()?.taskId;

    return this.taskData.list().find((task) => task.id === taskId)?.name ?? '';
  });
  private readonly workspaces = inject(WorkspaceDataService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private routerSub: Subscription | null = null;

  readonly user = computed(() => this.session.user());
  readonly avatarUrl = computed(() => {
    const metadata =
      ProfileMetadataSchema.safeParse(this.user()?.user_metadata).data ?? {};

    const avatarUrl = asOptionalString(metadata['avatar_url']);

    if (!avatarUrl) {
      return null;
    }

    const version = asOptionalString(metadata['avatar_version']);

    return appendCacheVersion(avatarUrl, version);
  });
  readonly notifications = this.notificationsService.list;
  readonly notificationsLoading = this.notificationsService.loadingState;
  readonly unreadNotifications = computed(
    () =>
      this.notifications().filter((notification) => !notification.isRead).length
  );
  readonly hasUnreadNotifications = computed(
    () => this.unreadNotifications() > 0
  );
  readonly notificationsOpen = signal(false);
  readonly profileMenuOpen = signal(false);
  readonly workspaceMenuOpen = signal(false);
  readonly workspaceList = this.workspaces.list;
  readonly selectedWorkspaceId = this.workspaces.selectedWorkspaceId;
  @ViewChild('workspaceTrigger')
  private workspaceTrigger?: ElementRef<HTMLButtonElement>;
  private focusWorkspaceSelection = false;

  readonly workspaceIcon = computed(() => {
    const selected = this.workspaceList().find(
      (workspace) => workspace.id === this.selectedWorkspaceId()
    );

    return selected ? this.iconForWorkspace(selected.kind) : 'folder-open';
  });
  readonly workspaceLabel = computed(
    () =>
      this.workspaceList().find(
        (workspace) => workspace.id === this.selectedWorkspaceId()
      )?.name ?? 'All'
  );
  readonly aboutModalOpen = signal(false);
  private readonly profileTrigger =
    viewChild<ElementRef<HTMLButtonElement>>('profileTrigger');
  private readonly notificationsTrigger = viewChild<
    ElementRef<HTMLButtonElement>
  >('notificationsTrigger');
  readonly searchTerm = this.viewState.searchTerm;
  readonly sidebarOpen = signal(false);
  readonly currentUrl = signal(this.router.url);
  readonly isDarkTheme = this.themeService.isDark;
  readonly brandLogoSrc = computed(() =>
    this.isDarkTheme() ? '/images/logo_230.png' : '/images/logo-light_230.png'
  );
  readonly themeButtonLabel = computed(() =>
    this.isDarkTheme() ? 'Switch to light theme' : 'Switch to dark theme'
  );
  readonly showTaskFab = computed(() => !isSheetRoute(this.currentUrl()));
  readonly buildCommit = environment.buildCommit;
  readonly buildCommitShort = shortCommit(environment.buildCommit);

  constructor() {
    useWorkspaceTheme();

    // The mobile drawer is a modal dialog hidden at the lg breakpoint; close it
    // when the layout widens so a hidden modal never leaves the page inert.
    afterNextRender(() => {
      if (typeof window.matchMedia === 'undefined') return;

      const wide = window.matchMedia('(min-width: 1024px)');

      const closeOnWide = (event: MediaQueryListEvent) => {
        if (event.matches) this.sidebarOpen.set(false);
      };

      wide.addEventListener('change', closeOnWide);
      this.destroyRef.onDestroy(() =>
        wide.removeEventListener('change', closeOnWide)
      );
    });

    const initialUrl = this.router.url;

    if (isRememberedAppUrl(initialUrl)) {
      this.viewState.rememberLastNonSheetAppUrl(initialUrl);
    }

    effect(() => {
      const user = this.user();

      if (user) {
        void this.notificationsService.refresh(user.id);
      } else {
        this.notificationsOpen.set(false);
        this.profileMenuOpen.set(false);
        this.aboutModalOpen.set(false);
      }
    });

    this.routerSub = this.router.events
      .pipe(
        filter(
          (event): event is NavigationEnd => event instanceof NavigationEnd
        )
      )
      .subscribe((event) => {
        this.currentUrl.set(event.urlAfterRedirects);

        if (isRememberedAppUrl(event.urlAfterRedirects)) {
          this.viewState.rememberLastNonSheetAppUrl(event.urlAfterRedirects);
        }

        this.profileMenuOpen.set(false);
        this.aboutModalOpen.set(false);
        this.notificationsOpen.set(false);
        this.sidebarOpen.set(false);
        this.workspaceMenuOpen.set(false);
      });
  }

  ngOnDestroy(): void {
    this.routerSub?.unsubscribe();
  }

  onSearchInput(event: Event) {
    const target =
      event.target instanceof HTMLInputElement ? event.target : null;

    this.viewState.updateSearchTerm(target?.value ?? '');
  }

  clearSearch(input?: HTMLInputElement | null): void {
    this.viewState.clearSearch();
    input?.focus();
  }

  workspaceSwatch(colorTheme = DEFAULT_WORKSPACE_THEME): string {
    return themeSwatch(colorTheme, this.isDarkTheme());
  }

  iconForWorkspace(kind: Workspace['kind']): string {
    return kind === 'work'
      ? 'briefcase'
      : kind === 'private'
      ? 'house'
      : 'folder';
  }

  toggleWorkspaceMenu(): void {
    this.workspaceMenuOpen.update((open) => !open);

    if (this.workspaceMenuOpen()) {
      this.profileMenuOpen.set(false);
      this.notificationsOpen.set(false);
    }
  }

  openWorkspaceMenu(event: Event): void {
    event.preventDefault();
    this.focusWorkspaceSelection = true;
    this.workspaceMenuOpen.set(true);
    this.profileMenuOpen.set(false);
    this.notificationsOpen.set(false);
  }

  // ArrowDown on the trigger moves into the list; the popover is hidden until
  // shown, so focus moves once it is open.
  onWorkspaceMenuShown(): void {
    if (!this.focusWorkspaceSelection) return;
    this.focusWorkspaceSelection = false;
    this.host.nativeElement
      .querySelector<HTMLButtonElement>(
        '.workspace-switcher__option[aria-pressed="true"]'
      )
      ?.focus();
  }

  selectWorkspace(workspaceId: string | null): void {
    this.workspaces.select(workspaceId);
    this.workspaceTrigger?.nativeElement.focus();
    this.workspaceMenuOpen.set(false);
    const selectedProjectId = this.viewState.selectedProjectId();

    if (selectedProjectId) {
      this.viewState.selectProject(null);
      void this.router.navigate(['/app']);
    }
  }

  toggleNotifications(): void {
    if (!this.notifications().length && !this.notificationsLoading()) {
      const userId = this.user()?.id;

      if (userId) {
        void this.notificationsService.refresh(userId);
      }
    }

    this.notificationsOpen.update((open) => !open);

    if (this.notificationsOpen()) {
      this.profileMenuOpen.set(false);
      this.workspaceMenuOpen.set(false);
    }
  }

  toggleProfileMenu(): void {
    this.profileMenuOpen.update((open) => !open);

    if (this.profileMenuOpen()) {
      this.notificationsOpen.set(false);
      this.workspaceMenuOpen.set(false);
      void this.emailMonitoring.checkAccess();
    }
  }

  closeProfileMenu(): void {
    this.profileMenuOpen.set(false);
  }

  closeNotifications(): void {
    this.notificationsOpen.set(false);
  }

  dismissNotifications(): void {
    this.closeNotifications();
    this.notificationsTrigger()?.nativeElement.focus();
  }

  openAboutModal(): void {
    this.profileMenuOpen.set(false);
    this.notificationsOpen.set(false);
    this.aboutModalOpen.set(true);
  }

  closeAboutModal(): void {
    this.aboutModalOpen.set(false);
  }

  onAboutDialogClosed(): void {
    this.aboutModalOpen.set(false);
    // The About button lives in the profile menu, which closes when the dialog
    // opens, so the browser cannot return focus to the invoker.
    this.profileTrigger()?.nativeElement.focus();
  }

  async markNotificationAsRead(notificationId: string): Promise<void> {
    await this.notificationsService.markAsRead(notificationId);
  }

  async markAllNotificationsAsRead(): Promise<void> {
    await this.notificationsService.markAllAsRead();
  }

  avatarInitial() {
    const email = this.user()?.email ?? '';

    return email ? email.charAt(0).toUpperCase() : '?';
  }

  async signOut(): Promise<void> {
    await this.auth.signOut();
    await this.router.navigateByUrl('/auth');
  }

  toggleSidebar(): void {
    this.sidebarOpen.update((open) => !open);
  }

  closeSidebar(): void {
    this.sidebarOpen.set(false);
  }

  toggleTheme(): void {
    this.themeService.toggleTheme();
  }
}

function asOptionalString(value: string | null | undefined): string | null {
  return value != null && value.trim().length > 0 ? value.trim() : null;
}

function appendCacheVersion(url: string, version: string | null): string {
  if (!version) {
    return url;
  }

  const separator = url.includes('?') ? '&' : '?';

  return `${url}${separator}v=${encodeURIComponent(version)}`;
}

function shortCommit(commit: string): string {
  const normalized = commit.trim();

  if (!normalized || normalized === 'unknown') {
    return 'unknown';
  }

  return normalized.slice(0, 12);
}

export function isRememberedAppUrl(url: string): boolean {
  const path = normalizeAppUrlPath(url);

  if (!path.startsWith('/app')) {
    return false;
  }

  if (path === '/app/settings') {
    return false;
  }

  if (path === '/app/task/new' || /^\/app\/task\/[^/]+\/edit$/.test(path)) {
    return false;
  }

  if (
    path === '/app/project/new' ||
    /^\/app\/project\/[^/]+\/edit$/.test(path)
  ) {
    return false;
  }

  return true;
}

export function isSheetRoute(url: string): boolean {
  const path = normalizeAppUrlPath(url);

  return (
    path === '/app/settings' ||
    path === '/app/task/new' ||
    /^\/app\/task\/[^/]+\/edit$/.test(path) ||
    path === '/app/project/new' ||
    /^\/app\/project\/[^/]+\/edit$/.test(path)
  );
}

function normalizeAppUrlPath(url: string): string {
  return url.split(/[?#]/, 1)[0] ?? url;
}
