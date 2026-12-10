//! cargo run --release -p jupter-index --example scan -- C:\
fn main() {
    let root = std::env::args().nth(1).unwrap_or("C:\\".into());
    let t = std::time::Instant::now();
    let ix = jupter_index::Index::build_from_scan(&root, |p| { eprintln!("{} itens", p.len()); true });
    println!("{:?} itens em {:?}; salvo em {:?}", ix.as_ref().map(|i| i.len()), t.elapsed(), jupter_index::service::index_file(&root));
}
