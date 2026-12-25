use rustpass::{crypto::kdf::MasterCredentials, layout::{Layout, Section, Field, LineKind}, links, model::{Database,Entry}};
use std::path::Path;
fn main() {
    let path = Path::new("relay-lab.kdbx");
    let creds = MasterCredentials::new(Some("disposable-lab-only".into()),None).unwrap();
    let mut db = Database::open(path,&creds).unwrap();
    let mode = std::env::args().nth(1).unwrap();
    let mut layout = Layout { credentials: Some("IPMI / LOM".into()), ..Default::default() };
    let mut fixture = Entry::new("Node-01");
    fixture.username = "labadmin".into();
    fixture.password = "Demo-only-01!".into();
    fixture.url = "https://ipmi.example.test".into();
    fixture.notes = "## Maintenance\n\n- Check RAID\n- Migrate VMs before reboot".into();
    for (title,key,val,kind) in [
        ("RAID","Controller","https://raid.example.test",LineKind::Website),
        ("SSH","Host","node01.example.test",LineKind::Text),
        ("SSH","SSH password","Demo-only-SSH!",LineKind::Secret),
        ("Hypervisor","Console","https://hv.example.test:8006",LineKind::Website),
        ("Services","Monitoring","https://monitor.example.test",LineKind::Website)] {
        if kind==LineKind::Website {fixture.add_additional_url(val);}
        fixture.set_custom_attribute(key,val,kind.is_secret());
        if !layout.sections.iter().any(|s|s.title==title) {
            layout.sections.push(Section{title:title.into(),fields:vec![]});
        }
        layout.sections.last_mut().unwrap().fields.push(Field{key:key.into(),kind});
    }
    layout.store(&mut fixture);
    if mode=="create" {
        let id=db.add_entry_at_path("Servers/Backup",Entry::new("Backup")).unwrap();
        links::store(&mut fixture,&[id]);
        db.add_entry_at_path("Servers/Node-01",fixture).unwrap();
        db.save_atomic(path,&creds).unwrap();
        return;
    }
    let e=db.resolve_entry("Servers/Node-01").unwrap();
    assert_eq!(e.username,"xc-admin");
    assert_eq!(e.url, fixture.url);
    assert_eq!(e.password.as_str(),fixture.password.as_str());
    assert_eq!(e.notes.replace("\r\n","\n"),fixture.notes);
    for a in &fixture.custom_attributes {
        let b=e.custom_attributes.iter().find(|b|b.key==a.key).unwrap();
        assert!(a.value.as_str()==b.value.as_str() && a.protected==b.protected,"field {}",a.key);
    }
    assert_eq!(e.additional_urls().count(),3);
    assert_eq!(Layout::of(e).unwrap(),layout);
    assert_eq!(links::of(e).unwrap(),vec![db.resolve_entry("Servers/Backup").unwrap().uuid]);
    assert_eq!(db.resolve_entry("Servers/XC-created").unwrap().username,"xc-user");
    println!("PASS KeePassXC edits, URLs, Markdown, attribute protection, sections, UUID link");
    db.resolve_entry_mut("Servers/XC-created").unwrap().username="rustpass-user".into();
    db.save_atomic(path,&creds).unwrap();
}
