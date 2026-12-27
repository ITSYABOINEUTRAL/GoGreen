import React, { lazy, Suspense, useEffect, useContext } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { useTranslation } from 'react-i18next';
import { AuthProvider, useAuth } from './context/AuthContext';
import { FavoritesProvider } from './context/FavoritesContext';
import { CompareProvider } from './context/CompareContext';
import { NetworkProvider } from './context/NetworkContext';
import { LoadingProvider, LoadingContext } from './context/LoadingContext';
import { ThemeProvider } from './context/ThemeContext';
import { setLoadingCallback, setLogoutCallback } from './api/client';
import ErrorBoundary from './components/ErrorBoundary';
import Navbar from './components/Navbar';
import AnnouncementBanner from './components/AnnouncementBanner';
import LoadingSpinner from './components/LoadingSpinner';
import PageLoader from './components/PageLoader';
import UpdatePrompt from './components/UpdatePrompt';
import { initSentry } from './utils/sentry';
import { getLocaleDirection } from './i18n';

const LoginPage = lazy(() => import('./pages/Auth').then(m => ({ default: m.LoginPage })));
const RegisterPage = lazy(() => import('./pages/Auth').then(m => ({ default: m.RegisterPage })));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const HarvestCalendar = lazy(() => import('./pages/HarvestCalendar'));
const ListingReport = lazy(() => import('./pages/ListingReport'));
const Reconciliation = lazy(() => import('./pages/Reconciliation'));
const Insights = lazy(() => import('./pages/Insights'));
const Team = lazy(() => import('./pages/Team'));
const Marketplace = lazy(() => import('./pages/Marketplace'));
const Compare = lazy(() => import('./pages/Compare'));
const ProductDetail = lazy(() => import('./pages/ProductDetail'));
const Wallet = lazy(() => import('./pages/Wallet'));
const Orders = lazy(() => import('./pages/Orders'));
const Cart = lazy(() => import('./pages/Cart'));
const Subscriptions = lazy(() => import('./pages/Subscriptions'));
const FarmerProfile = lazy(() => import('./pages/FarmerProfile'));
const FollowingFarmers = lazy(() => import('./pages/FollowingFarmers'));
const AdminDashboard = lazy(() => import('./pages/AdminDashboard'));
const AddressBook = lazy(() => import('./pages/AddressBook'));
const Settings = lazy(() => import('./pages/Settings'));
const AccountRecovery = lazy(() => import('./pages/Settings').then(m => ({ default: m.AccountRecovery })));
const CarbonMethodology = lazy(() => import('./pages/CarbonMethodology'));

function PrivateRoute({ children, role }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" />;
  if (role && user.role !== role) return <Navigate to="/" />;
  return children;
}

function Home() {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" />;
  if (user.role === 'admin') return <Navigate to="/admin" />;
  return <Navigate to={user.role === 'farmer' ? '/dashboard' : '/marketplace'} />;
}

export function AppContent() {
  const { startLoading, stopLoading } = useContext(LoadingContext);
  const { logout } = useAuth();
  const location = useLocation();
  const { i18n } = useTranslation();

  useEffect(() => {
    setLoadingCallback((isStart) => isStart ? startLoading() : stopLoading());
    setLogoutCallback(logout);
  }, [startLoading, stopLoading, logout]);

  // Keep document dir/lang in sync with the active i18n language
  useEffect(() => {
    const apply = (lng) => {
      document.documentElement.setAttribute('dir', getLocaleDirection(lng));
      document.documentElement.setAttribute('lang', lng);
    };
    apply(i18n.language);
    i18n.on('languageChanged', apply);
    return () => i18n.off('languageChanged', apply);
  }, [i18n]);

  // Announce page changes to screen readers
  useEffect(() => {
    const announcer = document.getElementById('page-announcer');
    if (announcer) announcer.textContent = `Navigated to ${document.title} (${location.pathname})`;
  }, [location.pathname]);

  return (
    <>
      <a
        href="#main-content"
        className="skip-link"
        onClick={() => document.getElementById('main-content')?.focus()}
      >
        Skip to main content
      </a>
      <AnnouncementBanner />
      <Navbar />
      <LoadingSpinner />
      <UpdatePrompt />
      <main id="main-content" tabIndex={-1} style={{ paddingTop: 24, outline: 'none' }}>
        <Suspense fallback={<PageLoader />}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/marketplace" element={<Marketplace />} />
            <Route path="/compare" element={<Compare />} />
            <Route path="/product/:id" element={<ProductDetail />} />
            <Route path="/dashboard" element={<PrivateRoute role="farmer"><Dashboard /></PrivateRoute>} />
            <Route path="/team" element={<PrivateRoute><Team /></PrivateRoute>} />
            <Route path="/listing-report" element={<PrivateRoute role="farmer"><ListingReport /></PrivateRoute>} />
            <Route path="/reconciliation" element={<PrivateRoute role="farmer"><Reconciliation /></PrivateRoute>} />
            <Route path="/insights" element={<PrivateRoute role="farmer"><Insights /></PrivateRoute>} />
            <Route path="/harvest-calendar" element={<PrivateRoute role="farmer"><HarvestCalendar /></PrivateRoute>} />
            <Route path="/wallet" element={<PrivateRoute><Wallet /></PrivateRoute>} />
            <Route path="/orders" element={<PrivateRoute><Orders /></PrivateRoute>} />
            <Route path="/cart" element={<PrivateRoute role="buyer"><Cart /></PrivateRoute>} />
            <Route path="/subscriptions" element={<PrivateRoute role="buyer"><Subscriptions /></PrivateRoute>} />
            <Route path="/admin" element={<PrivateRoute role="admin"><AdminDashboard /></PrivateRoute>} />
            <Route path="/farmer/:id" element={<FarmerProfile />} />
            <Route path="/following" element={<PrivateRoute role="buyer"><FollowingFarmers /></PrivateRoute>} />
            <Route path="/addresses" element={<PrivateRoute role="buyer"><AddressBook /></PrivateRoute>} />
            <Route path="/settings" element={<PrivateRoute><Settings /></PrivateRoute>} />
            <Route path="/recover" element={<AccountRecovery />} />
            <Route path="/carbon-methodology" element={<CarbonMethodology />} />
          </Routes>
        </Suspense>
      </main>
    </>
  );
}

export default function App() {
  React.useEffect(() => {
    initSentry();
  }, []);

  return (
    <HelmetProvider>
      <ErrorBoundary>
        <ThemeProvider>
          <AuthProvider>
            <FavoritesProvider>
              <CompareProvider>
                <LoadingProvider>
                  <NetworkProvider>
                    <AppContent />
                  </NetworkProvider>
                </LoadingProvider>
              </CompareProvider>
            </FavoritesProvider>
          </AuthProvider>
        </ThemeProvider>
      </ErrorBoundary>
    </HelmetProvider>
  );
}
