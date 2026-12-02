//! Everything kubewatcher knows that is not a screen: how commands are built and run,
//! how kubectl/helm/flux output is read, the journal, tooling, kubeconfig handling and
//! themes. The terminal UI (the `kubewatcher` crate) and the desktop app both build on it.

pub mod data_structures;
pub mod edit;
pub mod helpers;
pub mod ops;
pub mod runner;
